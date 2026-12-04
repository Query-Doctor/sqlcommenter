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


import psycopg2
import psycopg2.extensions
from google.cloud.sqlcommenter._cursor import CursorTagger

_DRIVER_INFO = dict(
    db_driver='psycopg2:%s' % psycopg2.__version__,
    dbapi_threadsafety=psycopg2.threadsafety,
    dbapi_level=psycopg2.apilevel,
    libpq_version=psycopg2.__libpq_version__,
    driver_paramstyle=psycopg2.paramstyle,
)


# This integration extends psycopg2.extensions.cursor
# by implementing a custom execute method.
#
# By default, it doesn't enable adding trace_id and span_id
# to SQL comments due to their ephemeral nature. You can opt-in
# by instead setting with_opentelemetry=True
def CommenterCursorFactory(
        with_framework=True, with_controller=True, with_route=True, with_method=True,
        with_opentelemetry=False, with_db_driver=False,
        with_dbapi_threadsafety=False, with_dbapi_level=False,
        with_libpq_version=False, with_driver_paramstyle=False,
        with_file=True, base=psycopg2.extensions.cursor):
    """
    A cursor class for psycopg2.connect(cursor_factory=...), or for
    connection.cursor(cursor_factory=...). `base` is the cursor class to
    extend, such as psycopg2.extras.RealDictCursor.
    """

    tagger = CursorTagger(
        _DRIVER_INFO,
        {
            'framework': with_framework,
            'controller': with_controller,
            'route': with_route,
            'method': with_method,
            'db_driver': with_db_driver,
            'dbapi_threadsafety': with_dbapi_threadsafety,
            'dbapi_level': with_dbapi_level,
            'libpq_version': with_libpq_version,
            'driver_paramstyle': with_driver_paramstyle,
        },
        with_opentelemetry,
        with_file,
    )

    class CommenterCursor(base):

        # psycopg2 %-formats the statement whenever args is not None.
        def execute(self, sql, args=None):
            return super().execute(tagger.tag(sql, args is not None), args)

        def executemany(self, sql, args_list):
            return super().executemany(tagger.tag(sql, True), args_list)

    return CommenterCursor
