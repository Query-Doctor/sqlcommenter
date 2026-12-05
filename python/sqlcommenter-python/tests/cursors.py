"""Connections with the commenter cursor factory, on each psycopg this environment has.

Each cursor also records the statement as the driver received it, since
pg_stat_statements keeps one text for statements that differ only in their comment.
"""
from importlib.util import find_spec

from . import pg

DRIVERS = [driver for driver in ("psycopg", "psycopg2") if find_spec(driver) is not None]

# The text of each statement sent through a connection from commenter_connection().
sent = []


def commenter_connection(driver=DRIVERS[0] if DRIVERS else None):
    if driver == "psycopg":
        import psycopg
        from query_doctor_sqlcommenter.psycopg.extension import CommenterCursorFactory

        class Recording(psycopg.Cursor):
            def execute(self, query, params=None, *args, **kwargs):
                # psycopg turns `%%` into `%` when it has parameters to merge.
                sent.append(query.replace("%%", "%") if params is not None else query)
                return super().execute(query, params, *args, **kwargs)

        return psycopg.connect(
            autocommit=True, cursor_factory=CommenterCursorFactory(base=Recording), **pg.connect_params()
        )
    import psycopg2
    import psycopg2.extensions
    from query_doctor_sqlcommenter.psycopg2.extension import CommenterCursorFactory

    class Recording(psycopg2.extensions.cursor):
        def execute(self, sql, args=None):
            try:
                return super().execute(sql, args)
            finally:
                # The text psycopg2 sent, parameters merged in.
                sent.append(self.query.decode())

    conn = psycopg2.connect(cursor_factory=CommenterCursorFactory(base=Recording), **pg.connect_params())
    conn.autocommit = True
    return conn


async def commenter_async_connection():
    import psycopg
    from query_doctor_sqlcommenter.psycopg.extension import CommenterCursorFactory

    class Recording(psycopg.AsyncCursor):
        async def execute(self, query, params=None, *args, **kwargs):
            sent.append(query.replace("%%", "%") if params is not None else query)
            return await super().execute(query, params, *args, **kwargs)

    return await psycopg.AsyncConnection.connect(
        autocommit=True, cursor_factory=CommenterCursorFactory(base=Recording), **pg.connect_params()
    )
