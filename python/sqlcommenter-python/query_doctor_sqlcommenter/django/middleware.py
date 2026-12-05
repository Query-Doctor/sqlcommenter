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


from contextvars import ContextVar

import django
from asgiref.sync import iscoroutinefunction, markcoroutinefunction
from django.conf import settings
from django.db import connections
from django.db.backends.signals import connection_created
from query_doctor_sqlcommenter import comment_sql
from query_doctor_sqlcommenter._caller import find_caller
from query_doctor_sqlcommenter.opentelemetry import get_opentelemetry_values

django_version = django.get_version()

# The request the middleware is serving, read by the wrapper on every connection.
_current_request = ContextVar('sqlcommenter_django_request', default=None)


class SqlCommenter:
    """
    Middleware that adds the request's controller and route to the comment
    every query carries. Also installs the query wrapper, for projects that
    list this middleware but not the app.
    """
    sync_capable = True
    async_capable = True

    def __init__(self, get_response):
        self.get_response = get_response
        if iscoroutinefunction(get_response):
            markcoroutinefunction(self)
        install()

    def __call__(self, request):
        if iscoroutinefunction(self):
            return self.__acall__(request)
        token = _current_request.set(request)
        try:
            return self.get_response(request)
        finally:
            _current_request.reset(token)

    async def __acall__(self, request):
        token = _current_request.set(request)
        try:
            return await self.get_response(request)
        finally:
            _current_request.reset(token)


def install():
    """
    Adds the query wrapper to every database connection: those this thread
    already has, and each one Django opens from now on, in any thread.
    """
    connection_created.connect(_on_connection_created, dispatch_uid=__name__)
    for connection in connections.all(initialized_only=True):
        _add_wrapper(connection)


def _on_connection_created(sender, connection, **kwargs):
    _add_wrapper(connection)


def _add_wrapper(connection):
    # The signal fires on every reconnect, and execute_wrappers outlives the connection.
    if _query_wrapper in connection.execute_wrappers:
        return
    # First in the list: connection.execute_wrapper() pops the last entry when
    # its block ends, and a wrapper appended inside that block would be the one
    # popped.
    connection.execute_wrappers.insert(0, _query_wrapper)


class QueryWrapper:
    """
    Appends the comment to each statement. Given a request, it describes that
    request; otherwise the one the middleware is serving, if any.
    """
    def __init__(self, request=None):
        self.request = request

    def __call__(self, execute, sql, params, many, context):
        with_framework = getattr(settings, 'SQLCOMMENTER_WITH_FRAMEWORK', True)
        with_controller = getattr(settings, 'SQLCOMMENTER_WITH_CONTROLLER', True)
        with_route = getattr(settings, 'SQLCOMMENTER_WITH_ROUTE', True)
        with_method = getattr(settings, 'SQLCOMMENTER_WITH_METHOD', True)
        with_app_name = getattr(settings, 'SQLCOMMENTER_WITH_APP_NAME', False)
        with_opentelemetry = getattr(settings, 'SQLCOMMENTER_WITH_OPENTELEMETRY', False)
        with_db_driver = getattr(settings, 'SQLCOMMENTER_WITH_DB_DRIVER', False)
        with_file = getattr(settings, 'SQLCOMMENTER_WITH_FILE', True)

        request = self.request if self.request is not None else _current_request.get()
        resolver_match = getattr(request, 'resolver_match', None)

        meta = dict(
            # Information about the controller.
            controller=resolver_match.view_name if resolver_match and with_controller else None,
            # route is the pattern that matched a request with a controller i.e. the regex
            # See https://docs.djangoproject.com/en/stable/ref/urlresolvers/#django.urls.ResolverMatch.route
            route=_route(resolver_match.route) if resolver_match and with_route else None,
            # The HTTP method, such as GET.
            method=getattr(request, 'method', None) if with_method else None,
            # app_name is the application namespace for the URL pattern that matches the URL.
            # See https://docs.djangoproject.com/en/stable/ref/urlresolvers/#django.urls.ResolverMatch.app_name
            app_name=(resolver_match.app_name or None) if resolver_match and with_app_name else None,
            # Framework centric information.
            framework=('django:%s' % django_version) if with_framework else None,
            # Information about the database and driver.
            db_driver=context['connection'].settings_dict.get('ENGINE', '') if with_db_driver else None,
            **get_opentelemetry_values() if with_opentelemetry else {}
        )
        if with_file:
            caller = find_caller()
            if caller is not None:
                meta['file'] = caller.file
                meta['func_name'] = caller.func_name

        # TODO: MySQL truncates logs > 1024B so prepend comments
        # instead of statements, if the engine is MySQL.
        # See:
        #  * https://github.com/basecamp/marginalia/issues/61
        #  * https://github.com/basecamp/marginalia/pull/80

        # Django's backends %-format the statement whenever it has parameters.
        sql = comment_sql(sql, meta, double_percent=params is not None or many)
        return execute(sql, params, many, context)


def _route(route):
    # Django's routes are relative to the site root, and a re_path route starts
    # with '^', which Django also drops when it joins an included route. Routes
    # in SPEC.md start with '/': '' becomes '/', '^archive/$' becomes '/archive/$'.
    return '/' + route.removeprefix('^')


_query_wrapper = QueryWrapper()
