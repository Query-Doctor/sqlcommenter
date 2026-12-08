"""Tags each statement a Peewee Postgres database sends through execute_sql with its caller.

    from query_doctor_sqlcommenter_peewee import instrument
    db = instrument(PostgresqlDatabase("app"))   # or a pooled, ext or proxy database

Each statement gets a SQLCommenter comment such as
`/*db_driver='peewee',file='%2Fsrv%2Fapp%2Forders.py%3A42%3A9',func_name='list_orders'*/`.
"""
import sys

import peewee

from ._caller import find_caller
from ._request import request_tags
from ._serialize import already_has_trailing_comment, append_comment, serialize_tags

__all__ = ["instrument"]

_MARK = "_sqlcommenter_peewee_instrumented"


def instrument(database):
    """Adds the tags to every statement `database` sends through `execute_sql`.

    Takes a PostgresqlDatabase or any subclass (pooled, ext, psycopg 3, asyncio), or
    a DatabaseProxy. Safe to call twice.
    """
    if isinstance(database, peewee.Proxy):
        if database.obj is not None:
            instrument(database.obj)
        database.attach_callback(lambda obj: obj is not None and instrument(obj))
        return database
    if not isinstance(database, peewee.PostgresqlDatabase):
        raise TypeError(
            f"sqlcommenter-peewee supports Postgres databases, not {type(database).__name__}"
        )
    if getattr(database, _MARK, False):
        return database
    pwasyncio = sys.modules.get("playhouse.pwasyncio")
    if pwasyncio is not None and isinstance(database, pwasyncio.AsyncDatabaseMixin):
        # Its asyncpg connection rewrites %% to % only when there are parameters.
        _wrap(database, "execute_sql", formats_percent=bool)
        # Called directly by app code; execute_sql's own call arrives already tagged.
        _wrap(database, "aexecute_sql", formats_percent=bool)
        # iterate() streams through its connection's execute_iter, past both of those.
        _wrap_connections(database)
    else:
        # Peewee sends `params or ()`, and psycopg2 and psycopg 3 both format against ().
        _wrap(database, "execute_sql", formats_percent=lambda params: True)
    setattr(database, _MARK, True)
    return database


def _wrap(database, name, formats_percent):
    original = getattr(database, name)

    def tagged(sql, params=None, *args, **kwargs):
        return original(_tag(sql, formats_percent(params)), params, *args, **kwargs)

    setattr(database, name, tagged)


def _wrap_connections(database):
    original = database.aconnect

    async def aconnect(*args, **kwargs):
        conn = await original(*args, **kwargs)
        if not getattr(conn, _MARK, False):
            # Like _execute, execute_iter rewrites %% to % only when there are parameters.
            _wrap(conn, "execute_iter", formats_percent=bool)
            setattr(conn, _MARK, True)
        return conn

    database.aconnect = aconnect


def _tag(sql, double_percent):
    # A psycopg `sql.Composed` or bytes statement goes through as Peewee would send it.
    if not isinstance(sql, str) or already_has_trailing_comment(sql):
        return sql
    tags = [("db_driver", "peewee")]
    caller = find_caller()
    if caller is not None:
        tags.append(("file", caller.file))
        if caller.func_name is not None:
            tags.append(("func_name", caller.func_name))
    tags.extend(request_tags())
    comment = serialize_tags(tags)
    if double_percent:
        comment = comment.replace("%", "%%")
    return append_comment(sql, comment)
