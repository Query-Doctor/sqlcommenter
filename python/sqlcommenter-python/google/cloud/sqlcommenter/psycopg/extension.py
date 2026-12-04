import inspect

import psycopg
from google.cloud.sqlcommenter._cursor import CursorTagger
from psycopg import sql as psycopg_sql

_DRIVER_INFO = dict(
    db_driver='psycopg:%s' % psycopg.__version__,
    dbapi_threadsafety=psycopg.threadsafety,
    dbapi_level=psycopg.apilevel,
    libpq_version=psycopg.pq.version(),
    driver_paramstyle=psycopg.paramstyle,
)


def CommenterCursorFactory(
        with_framework=True, with_controller=True, with_route=True, with_method=True,
        with_opentelemetry=False, with_db_driver=False,
        with_dbapi_threadsafety=False, with_dbapi_level=False,
        with_libpq_version=False, with_driver_paramstyle=False,
        with_file=True, base=psycopg.Cursor):
    """
    A cursor class for psycopg.connect(cursor_factory=...). `base` is the
    cursor class to extend: psycopg.Cursor by default, psycopg.ClientCursor,
    or psycopg.AsyncCursor for AsyncConnection.connect(cursor_factory=...).
    For named cursors, pass psycopg.ServerCursor or psycopg.AsyncServerCursor
    and set the connection's server_cursor_factory.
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

    def tag(cursor, query, double_percent):
        # A sql.Composed or sql.SQL statement is tagged as the text psycopg would send.
        if isinstance(query, psycopg_sql.Composable):
            query = query.as_string(cursor)
        return tagger.tag(query, double_percent)

    # psycopg parses placeholders, and turns %% into %, only when params is not None.
    if inspect.iscoroutinefunction(base.execute):
        class CommenterCursor(base):
            async def execute(self, query, params=None, *args, **kwargs):
                return await super().execute(tag(self, query, params is not None), params, *args, **kwargs)

            async def executemany(self, query, params_seq, *args, **kwargs):
                return await super().executemany(tag(self, query, True), params_seq, *args, **kwargs)

            def stream(self, query, params=None, *args, **kwargs):
                return super().stream(tag(self, query, params is not None), params, *args, **kwargs)
    else:
        class CommenterCursor(base):
            def execute(self, query, params=None, *args, **kwargs):
                return super().execute(tag(self, query, params is not None), params, *args, **kwargs)

            def executemany(self, query, params_seq, *args, **kwargs):
                return super().executemany(tag(self, query, True), params_seq, *args, **kwargs)

            def stream(self, query, params=None, *args, **kwargs):
                return super().stream(tag(self, query, params is not None), params, *args, **kwargs)

    return CommenterCursor
