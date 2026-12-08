"""Queries sent after a suspension, or from a task or thread the app started, name their own line.

Needs SQLCOMMENTER_PG as in test_postgres.py.
"""
import asyncio
import os
import threading
import uuid

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from query_doctor_sqlcommenter_sqlalchemy import instrument

from .test_postgres import PG, fresh_pg_stat_statements, qualname, site, stored_tags  # noqa: F401

pytestmark = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")
HERE = os.path.abspath(__file__)


def test_a_query_after_a_real_suspension_in_a_task_names_its_line():
    marker = f"m_{uuid.uuid4().hex}"

    async def load(conn):
        # A timer, not an already-resolved future: the task really leaves the loop here.
        await asyncio.sleep(0.01)
        await conn.execute(sa.text(f"SELECT 1 AS {marker}"))  # site: after-sleep

    async def main():
        engine = instrument(create_async_engine(f"postgresql+asyncpg://{PG}"))
        async with engine.connect() as conn:
            await asyncio.create_task(load(conn))
        await engine.dispose()

    asyncio.run(main())
    tags = stored_tags(marker)
    assert tags["file"] == site(HERE, "after-sleep", "await conn.execute")
    assert tags["func_name"] == qualname(load)


def test_concurrent_tasks_each_name_their_own_line():
    marker = f"m_{uuid.uuid4().hex}"

    async def orders(engine, both_started):
        async with engine.connect() as conn:
            both_started.set()
            await conn.execute(sa.text(f"SELECT 1 AS {marker}_orders"))  # site: task-orders

    async def carts(engine, both_started):
        async with engine.connect() as conn:
            await both_started.wait()
            await conn.execute(sa.text(f"SELECT 1, 2 AS {marker}_carts"))  # site: task-carts

    async def main():
        engine = instrument(create_async_engine(f"postgresql+asyncpg://{PG}"))
        both_started = asyncio.Event()
        await asyncio.gather(orders(engine, both_started), carts(engine, both_started))
        await engine.dispose()

    asyncio.run(main())
    orders_tags = stored_tags(f"{marker}_orders")
    carts_tags = stored_tags(f"{marker}_carts")
    assert orders_tags["file"] == site(HERE, "task-orders", "await conn.execute")
    assert orders_tags["func_name"] == qualname(orders)
    assert carts_tags["file"] == site(HERE, "task-carts", "await conn.execute")
    assert carts_tags["func_name"] == qualname(carts)


def test_a_query_on_a_thread_the_app_started_names_its_line():
    engine = instrument(sa.create_engine(f"postgresql+psycopg2://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"

    def load():
        with engine.connect() as conn:
            conn.execute(sa.text(f"SELECT 1 AS {marker}"))  # site: thread

    thread = threading.Thread(target=load)
    thread.start()
    thread.join()
    tags = stored_tags(marker)
    assert tags["file"] == site(HERE, "thread", "conn.execute")
    assert tags["func_name"] == qualname(load)
