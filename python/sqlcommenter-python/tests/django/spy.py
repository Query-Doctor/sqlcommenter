"""Records each statement as the driver receives it.

pg_stat_statements keeps one text per statement and its statement id ignores
comments, so two call sites or two routes that send the same SQL share one
entry. What each one sent is read here instead.
"""
from contextlib import contextmanager

from django.db import connections
from django.db.backends.signals import connection_created


@contextmanager
def sent():
    """The statements every connection sends inside the block, on any thread, with their tags."""
    texts = []
    wrapped = []

    def record(execute, sql, params, many, context):
        # The driver %-formats a statement with parameters, turning `%%` back into `%`.
        texts.append(sql.replace("%%", "%") if params is not None or many else sql)
        return execute(sql, params, many, context)

    def add(connection, **kwargs):
        # After the SQLCommenter wrapper, which is first in the list and so runs first.
        if record not in connection.execute_wrappers:
            connection.execute_wrappers.append(record)
            wrapped.append(connection)

    for connection in connections.all():
        add(connection)
    connection_created.connect(add)
    try:
        yield texts
    finally:
        connection_created.disconnect(add)
        for connection in wrapped:
            connection.execute_wrappers.remove(record)
