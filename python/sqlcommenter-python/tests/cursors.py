"""A connection with the commenter cursor factory, on whichever psycopg this environment has."""
from importlib.util import find_spec

from . import pg


def commenter_connection():
    if find_spec("psycopg") is not None:
        import psycopg
        from google.cloud.sqlcommenter.psycopg.extension import CommenterCursorFactory

        return psycopg.connect(autocommit=True, cursor_factory=CommenterCursorFactory(), **pg.connect_params())
    import psycopg2
    from google.cloud.sqlcommenter.psycopg2.extension import CommenterCursorFactory

    conn = psycopg2.connect(cursor_factory=CommenterCursorFactory(), **pg.connect_params())
    conn.autocommit = True
    return conn
