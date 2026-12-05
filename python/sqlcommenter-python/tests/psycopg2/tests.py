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
from unittest import TestCase, mock

import psycopg2.extensions
from query_doctor_sqlcommenter._serialize import _encode
from query_doctor_sqlcommenter.psycopg2.extension import CommenterCursorFactory

from ..opentelemetry_mock import mock_opentelemetry_context

HERE = os.path.abspath(__file__)


class Recorder(psycopg2.extensions.cursor):
    """Records what the commenter cursor hands to psycopg2 instead of sending it."""

    def execute(self, sql, args=None):
        self.sent = (sql, args)

    def executemany(self, sql, args_list):
        self.sent = (sql, args_list)


def recording_cursor(**kwargs):
    class Cursor(CommenterCursorFactory(**kwargs), Recorder):
        pass

    # No connection: Recorder never touches the C cursor's state.
    return Cursor.__new__(Cursor)


class Psycopg2TestCase(TestCase):

    def assertSQL(self, sql, **kwargs):
        cursor = recording_cursor(with_file=False, **kwargs)
        cursor.execute('SELECT 1;')
        self.assertEqual(cursor.sent, (sql, None))


class Tests(Psycopg2TestCase):

    def test_no_args(self):
        self.assertSQL('SELECT 1;')

    def test_db_driver(self):
        self.assertSQL(
            "SELECT 1/*db_driver='{}'*/;".format(_encode('psycopg2:' + psycopg2.__version__)),
            with_db_driver=True,
        )

    def test_dbapi_threadsafety(self):
        self.assertSQL(
            "SELECT 1/*dbapi_threadsafety='{}'*/;".format(psycopg2.threadsafety),
            with_dbapi_threadsafety=True,
        )

    def test_driver_paramstyle(self):
        self.assertSQL(
            "SELECT 1/*driver_paramstyle='{}'*/;".format(psycopg2.paramstyle),
            with_driver_paramstyle=True,
        )

    def test_dbapi_level(self):
        self.assertSQL(
            "SELECT 1/*dbapi_level='{}'*/;".format(psycopg2.apilevel),
            with_dbapi_level=True,
        )

    def test_libpq_version(self):
        self.assertSQL(
            "SELECT 1/*libpq_version='{}'*/;".format(psycopg2.__libpq_version__),
            with_libpq_version=True,
        )

    def test_opentelemetry(self):
        with mock_opentelemetry_context():
            self.assertSQL(
                "SELECT 1/*traceparent='00-000000000000000000000000deadbeef-000000000000beef-00',"
                "tracestate='some_key%3Dsome_value'*/;",
                with_opentelemetry=True,
            )

    def test_the_file_is_the_line_that_called_execute(self):
        cursor = recording_cursor()
        line = sys._getframe().f_lineno + 1
        cursor.execute('SELECT 1')
        self.assertIn("file='{}".format(_encode(f'{HERE}:{line}')), cursor.sent[0])
        self.assertIn("func_name=", cursor.sent[0])

    def test_percent_is_doubled_only_when_psycopg2_formats(self):
        cursor = recording_cursor()
        cursor.execute('SELECT 1')
        self.assertNotIn('%%', cursor.sent[0])
        cursor.execute('SELECT %s', ())
        self.assertIn("file='{}".format(_encode(HERE).replace('%', '%%')), cursor.sent[0])
        cursor.executemany('SELECT %s', [(1,)])
        self.assertIn("file='{}".format(_encode(HERE).replace('%', '%%')), cursor.sent[0])


class FlaskTests(Psycopg2TestCase):
    flask_info = {
        'framework': 'flask',
        'controller': 'c',
        'route': '/',
        'method': 'GET',
    }

    @mock.patch('query_doctor_sqlcommenter._cursor.get_framework_info', return_value=flask_info)
    def test_all_data(self, get_info):
        self.assertSQL(
            "SELECT 1/*controller='c',framework='flask',method='GET',route='%2F'*/;",
        )

    @mock.patch('query_doctor_sqlcommenter._cursor.get_framework_info', return_value=flask_info)
    def test_framework_disabled(self, get_info):
        self.assertSQL(
            "SELECT 1/*controller='c',method='GET',route='%2F'*/;",
            with_framework=False,
        )

    @mock.patch('query_doctor_sqlcommenter._cursor.get_framework_info', return_value=flask_info)
    def test_controller_disabled(self, get_info):
        self.assertSQL(
            "SELECT 1/*framework='flask',method='GET',route='%2F'*/;",
            with_controller=False,
        )

    @mock.patch('query_doctor_sqlcommenter._cursor.get_framework_info', return_value=flask_info)
    def test_route_disabled(self, get_info):
        self.assertSQL(
            "SELECT 1/*controller='c',framework='flask',method='GET'*/;",
            with_route=False,
        )

    @mock.patch('query_doctor_sqlcommenter._cursor.get_framework_info', return_value=flask_info)
    def test_method_disabled(self, get_info):
        self.assertSQL(
            "SELECT 1/*controller='c',framework='flask',route='%2F'*/;",
            with_method=False,
        )
