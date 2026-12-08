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
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from query_doctor_sqlcommenter_sqlalchemy import instrument

from .test_postgres import PG, fresh_pg_stat_statements, stored_tags  # noqa: F401

pytestmark = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")


def run_on_a_thread(target):
    thread = threading.Thread(target=target)
    thread.start()
    thread.join()


def test_a_thread_running_only_library_code_sends_no_file():
    engine = instrument(sa.create_engine(f"postgresql+psycopg2://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    with engine.connect() as conn:
        run_on_a_thread(functools.partial(conn.exec_driver_sql, f"SELECT 1 AS {marker}"))
    assert stored_tags(marker) == {"db_driver": "sqlalchemy"}


def from_a_console_script(fn):
    """`fn`, called from code that claims to be a console script such as `bin/gunicorn`."""
    namespace = {}
    path = os.path.join(sysconfig.get_paths()["scripts"], "gunicorn")
    exec(compile("def main(fn):\n    return fn()\n", path, "exec"), namespace)
    return functools.partial(namespace["main"], fn)


def test_a_console_script_running_only_library_code_sends_no_file():
    engine = instrument(sa.create_engine(f"postgresql+psycopg2://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    with engine.connect() as conn:
        run_on_a_thread(from_a_console_script(functools.partial(conn.exec_driver_sql, f"SELECT 1 AS {marker}")))
    assert stored_tags(marker) == {"db_driver": "sqlalchemy"}


def test_a_greenlet_running_only_library_code_does_not_borrow_its_parents_line():
    # Under gevent the parent is the hub, whose own parent holds the main script's frames.
    greenlet = pytest.importorskip("greenlet")
    engine = instrument(sa.create_engine(f"postgresql+psycopg2://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    with engine.connect() as conn:
        greenlet.greenlet(functools.partial(conn.exec_driver_sql, f"SELECT 1 AS {marker}")).switch()
    assert stored_tags(marker) == {"db_driver": "sqlalchemy"}


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="Limit: a task keeps no frame of the code that created it, so the first app frame "
    "below the event loop, here the asyncio.run line, is sent instead",
)
def test_a_task_running_only_library_code_sends_no_file():
    marker = f"m_{uuid.uuid4().hex}"

    async def main():
        engine = instrument(create_async_engine(f"postgresql+asyncpg://{PG}"))
        async with engine.connect() as conn:
            # Stands in for a library that schedules its own query, such as a background refresh.
            await asyncio.ensure_future(conn.execute(sa.text(f"SELECT 1 AS {marker}")))
        await engine.dispose()

    asyncio.run(main())
    assert stored_tags(marker) == {"db_driver": "sqlalchemy"}
