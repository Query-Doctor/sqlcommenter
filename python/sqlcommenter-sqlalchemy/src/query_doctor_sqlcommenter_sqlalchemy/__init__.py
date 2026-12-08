"""Tags every statement an SQLAlchemy engine sends with the code that issued it.

    from query_doctor_sqlcommenter_sqlalchemy import instrument
    engine = instrument(create_engine(url))   # or create_async_engine(url)

Each statement gets a SQLCommenter comment such as
`/*db_driver='sqlalchemy',file='%2Fsrv%2Fapp%2Forders.py%3A42%3A9',func_name='list_orders'*/`.
"""
from sqlalchemy import event

from ._caller import find_caller
from ._request import request_tags
from ._serialize import already_has_trailing_comment, append_comment, serialize_tags

__all__ = ["instrument"]

# Drivers with these paramstyles run %-formatting over the statement text.
_PERCENT_FORMATTING = ("format", "pyformat")


def instrument(engine):
    """Adds the tags to every statement `engine` sends. Safe to call twice."""
    sync_engine = getattr(engine, "sync_engine", engine)
    if not event.contains(sync_engine, "before_cursor_execute", _tag):
        event.listen(sync_engine, "before_cursor_execute", _tag, retval=True)
    return engine


def _driver_formats_percent(dialect, parameters, context) -> bool:
    if dialect.paramstyle not in _PERCENT_FORMATTING:
        return False
    # Mirrors Connection._execute_context: with no parameters and `no_parameters`
    # set, SQLAlchemy calls cursor.execute(statement) and the driver formats nothing.
    return not (not parameters and context is not None and context.no_parameters)


def _tag(conn, cursor, statement, parameters, context, executemany):
    if already_has_trailing_comment(statement):
        return statement, parameters
    tags = [("db_driver", "sqlalchemy")]
    caller = find_caller()
    if caller is not None:
        tags.append(("file", caller.file))
        if caller.func_name is not None:
            tags.append(("func_name", caller.func_name))
    tags.extend(request_tags())
    comment = serialize_tags(tags)
    if _driver_formats_percent(conn.dialect, parameters, context):
        comment = comment.replace("%", "%%")
    return append_comment(statement, comment), parameters
