"""A statement sent with no app code on its stack carries no `file`, never a library path.

Needs SQLCOMMENTER_PG as in test_postgres.py.
"""
import asyncio
import functools
import os
import sysconfig
import threading
import uuid

import pytest

from query_doctor_sqlcommenter_peewee import instrument

from .test_postgres import (  # noqa: F401
    PEEWEE_4,
    PG,
    connect_params,
    database,
    fresh_pg_stat_statements,
    stored_tags,
)

pytestmark = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")


def run_on_a_thread(target):
    thread = threading.Thread(target=target)
    thread.start()
    thread.join()


def from_a_console_script(fn):
    """`fn`, called from code that claims to be a console script such as `bin/gunicorn`."""
    namespace = {}
    path = os.path.join(sysconfig.get_paths()["scripts"], "gunicorn")
    exec(compile("def main(fn):\n    return fn()\n", path, "exec"), namespace)
    return functools.partial(namespace["main"], fn)


def library_query(db, sql):
    """A query sent by Peewee alone, on a connection it opens and closes itself."""
    return functools.partial(db.connection_context()(db.execute_sql), sql)


def test_a_thread_running_only_library_code_sends_no_file():
    db = database("psycopg2")
    marker = f"m_{uuid.uuid4().hex}"
    run_on_a_thread(library_query(db, f"SELECT 1 AS {marker}"))
    db.close()
    assert stored_tags(f"%{marker}%") == {"db_driver": "peewee"}


def test_a_console_script_running_only_library_code_sends_no_file():
    db = database("psycopg2")
    marker = f"m_{uuid.uuid4().hex}"
    run_on_a_thread(from_a_console_script(library_query(db, f"SELECT 1 AS {marker}")))
    db.close()
    assert stored_tags(f"%{marker}%") == {"db_driver": "peewee"}


def test_a_greenlet_running_only_library_code_does_not_borrow_its_parents_line():
    # Under gevent the parent is the hub, whose own parent holds the main script's frames.
    greenlet = pytest.importorskip("greenlet")
    db = database("psycopg2")
    marker = f"m_{uuid.uuid4().hex}"
    greenlet.greenlet(functools.partial(db.execute_sql, f"SELECT 1 AS {marker}")).switch()
    db.close()
    assert stored_tags(f"%{marker}%") == {"db_driver": "peewee"}


@pytest.mark.skipif(not PEEWEE_4, reason="playhouse.pwasyncio arrived in Peewee 4")
@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="Limit: a task keeps no frame of the code that created it, so the first app frame "
    "below the event loop, here the asyncio.run line, is sent instead",
)
def test_a_task_running_only_library_code_sends_no_file():
    pytest.importorskip("asyncpg")
    from playhouse.pwasyncio import AsyncPostgresqlDatabase

    name, params = connect_params()
    marker = f"m_{uuid.uuid4().hex}"

    async def main():
        db = instrument(AsyncPostgresqlDatabase(name, **params))
        # Stands in for a library that schedules its own query, such as a background refresh.
        await asyncio.ensure_future(db.run(db.execute_sql, f"SELECT 1 AS {marker}"))
        await db.close_pool()

    asyncio.run(main())
    assert stored_tags(f"%{marker}%") == {"db_driver": "peewee"}
