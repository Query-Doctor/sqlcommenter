#!/usr/bin/python
#
# Copyright 2019 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

import os
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

import django
from django.db import connection, connections
from django.http import HttpRequest
from django.test import TestCase, TransactionTestCase, override_settings
from django.urls import resolve, reverse
from query_doctor_sqlcommenter._serialize import _encode
from query_doctor_sqlcommenter.django.middleware import (
    QueryWrapper, SqlCommenter,
)

from ..opentelemetry_mock import mock_opentelemetry_context
from . import views
from .models import Author

HERE = os.path.abspath(__file__)


@contextmanager
def capture(using='default'):
    """The statements as they leave the SQLCommenter wrapper, which runs first."""
    sent = []

    def record(execute, sql, params, many, context):
        sent.append(sql)
        return execute(sql, params, many, context)

    with connections[using].execute_wrapper(record):
        yield sent


def doubled(text):
    # The ORM passes parameters, so the driver %-formats and `%` is sent doubled.
    return _encode(text).replace('%', '%%')


class Tests(TestCase):
    databases = '__all__'

    @staticmethod
    def get_request(path):
        request = HttpRequest()
        request.method = 'GET'
        request.resolver_match = resolve(path)
        return request

    def get_query(self, path='/', view=views.home, using='default'):
        with capture(using) as sent:
            SqlCommenter(view)(self.get_request(path))
        self.assertEqual(len(sent), 1)
        return sent[0]

    def assertRoute(self, route, query):
        self.assertIn("route='%s'" % doubled(route), query)

    def test_basic(self):
        query = self.get_query()
        self.assertIn("/*controller='home'", query)
        self.assertIn("framework='%s'" % doubled('django:' + django.get_version()), query)
        self.assertRoute('/', query)
        self.assertIn("method='GET'", query)

    def test_basic_multiple_db_support(self):
        query = self.get_query(path='/other/', view=views.home_other_db, using='other')
        self.assertIn("/*controller='some-other-db-path'", query)
        self.assertIn("framework='%s'" % doubled('django:' + django.get_version()), query)
        self.assertRoute('/other/', query)

    def test_basic_disabled(self):
        with self.settings(
                SQLCOMMENTER_WITH_CONTROLLER=False, SQLCOMMENTER_WITH_ROUTE=False, SQLCOMMENTER_WITH_METHOD=False,
                SQLCOMMENTER_WITH_FRAMEWORK=False, SQLCOMMENTER_WITH_FILE=False):
            query = self.get_query('/path/')
            self.assertNotIn('/*', query)

    def test_non_root_path(self):
        query = self.get_query(path='/path/')
        self.assertIn("/*controller='some-path'", query)
        self.assertRoute('/path/', query)

    def test_route_keeps_its_converters(self):
        query = self.get_query(path='/authors/7/')
        self.assertRoute('/authors/<int:pk>/', query)

    def test_regex_route_starts_with_a_slash_in_place_of_its_caret(self):
        query = self.get_query(path='/archive/2026/')
        self.assertRoute('/archive/(?P<year>[0-9]{4})/$', query)

    def test_app_path(self):
        with self.settings(SQLCOMMENTER_WITH_APP_NAME=True):
            query = self.get_query(path=reverse('app_urls:app-path'))
            self.assertIn("/*app_name='app_urls'", query)
            self.assertIn("controller='%s'" % doubled('app_urls:app-path'), query)
            self.assertRoute('/app-urls/app-path/', query)

    def test_app_name_disabled(self):
        query = self.get_query(path=reverse('app_urls:app-path'))
        self.assertNotIn('app_name=', query)

    def test_empty_app_name(self):
        """An empty app_name is omitted."""
        with self.settings(SQLCOMMENTER_WITH_APP_NAME=True):
            query = self.get_query()
            self.assertNotIn("app_name=", query)

    def test_db_driver(self):
        with self.settings(SQLCOMMENTER_WITH_DB_DRIVER=True):
            query = self.get_query()
            engine = connection.settings_dict['ENGINE']
            self.assertIn("db_driver='%s'" % engine, query)

    def test_db_driver_disabled(self):
        query = self.get_query()
        self.assertNotIn('db_driver=', query)

    def test_the_file_is_the_view_line_that_ran_the_query(self):
        query = self.get_query()
        views_file = os.path.abspath(views.__file__)
        line = views.home.__code__.co_firstlineno + 1
        self.assertIn("file='%s" % doubled(f'{views_file}:{line}'), query)
        self.assertIn("func_name='home'", query)

    def test_file_disabled(self):
        with self.settings(SQLCOMMENTER_WITH_FILE=False):
            query = self.get_query()
            self.assertNotIn('file=', query)
            self.assertNotIn('func_name=', query)

    def test_a_query_outside_a_request_has_a_file_and_no_controller(self):
        with capture() as sent:
            line = sys._getframe().f_lineno + 1
            Author.objects.count()
        self.assertNotIn('controller=', sent[0])
        self.assertIn("file='%s" % doubled(f'{HERE}:{line}'), sent[0])

    def test_a_statement_without_parameters_keeps_a_single_percent(self):
        with capture() as sent, connection.cursor() as cursor:
            cursor.execute("SELECT '50%'")
        self.assertIn("file='%s" % _encode(HERE), sent[0])
        self.assertNotIn('%%', sent[0])

    def test_executemany_doubles_the_percent(self):
        with capture() as sent, connection.cursor() as cursor:
            table = connection.ops.quote_name(Author._meta.db_table)
            cursor.executemany(f'INSERT INTO {table} (name) VALUES (%s)', [('a',), ('b',)])
        self.assertIn("file='%s" % doubled(HERE), sent[0])

    def test_opentelemetry_disabled(self):
        """OpenTelemetry fields are omitted by default."""
        query = self.get_query()
        self.assertNotIn("traceparent", query)
        self.assertNotIn("tracestate", query)

    def test_opentelemetry_enabled(self):
        with mock_opentelemetry_context(), self.settings(SQLCOMMENTER_WITH_OPENTELEMETRY=True):
            query = self.get_query()
            self.assertIn(
                "traceparent='00-000000000000000000000000deadbeef-000000000000beef-00',"
                "tracestate='some_key%%3Dsome_value'",
                query,
            )

    def test_a_request_through_the_middleware_counts_as_one_query(self):
        # The old wrapper also appended its statement to queries_log, so
        # assertNumQueries saw every query twice.
        with self.assertNumQueries(1):
            self.client.get('/')

    def test_a_wrapper_of_the_app_still_pops_its_own_entry(self):
        def blocker(execute, sql, params, many, context):
            return execute(sql, params, many, context)

        before = list(connection.execute_wrappers)
        with connection.execute_wrapper(blocker):
            Author.objects.count()
        self.assertEqual(connection.execute_wrappers, before)

    def test_an_explicit_query_wrapper_leaves_the_comment_alone(self):
        # Upstream's tests stacked QueryWrapper(request) by hand; the second one
        # finds a trailing comment and passes the statement through.
        with capture() as sent:
            with connection.execute_wrapper(QueryWrapper(self.get_request('/path/'))):
                Author.objects.count()
        self.assertEqual(sent[0].count('/*'), 1)


@override_settings(DEBUG=True)
class OtherThreadTests(TransactionTestCase):
    databases = '__all__'

    def test_a_connection_opened_in_another_thread_is_tagged(self):
        # Celery's thread pool and threaded servers open one connection per thread.
        def count_in_a_new_thread():
            try:
                with capture() as sent:
                    Author.objects.count()
                return sent
            finally:
                connection.close()

        with ThreadPoolExecutor(max_workers=1) as executor:
            sent = executor.submit(count_in_a_new_thread).result()
        line = count_in_a_new_thread.__code__.co_firstlineno + 3
        self.assertIn("file='%s" % doubled(f'{HERE}:{line}'), sent[0])
