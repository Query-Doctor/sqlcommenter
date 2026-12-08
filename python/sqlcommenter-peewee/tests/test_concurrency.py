"""Queries sent after a suspension, or from a task or thread the app started, name their own line.

Needs SQLCOMMENTER_PG as in test_postgres.py.
"""
import asyncio
import os
import threading
import uuid

import peewee
import psycopg2
import pytest

from query_doctor_sqlcommenter_peewee import instrument

from .test_postgres import (  # noqa: F401
    PEEWEE_4,
    PG,
    connect_params,
    database,
    fresh_pg_stat_statements,
    qualname,
    read_tags,
    site,
    stored_tags,
)

def text_received(pattern):
    """The text of the one statement another session is running whose text matches `pattern`."""
    name, params = connect_params()
    with psycopg2.connect(dbname=name, **params) as conn, conn.cursor() as cur:
        cur.execute(
            "SELECT query FROM pg_stat_activity WHERE query LIKE %s AND pid <> pg_backend_pid()",
            (pattern,),
        )
        [(text,)] = cur.fetchall()
    return text


pytestmark = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")
needs_pwasyncio = pytest.mark.skipif(not PEEWEE_4, reason="playhouse.pwasyncio arrived in Peewee 4")
HERE = os.path.abspath(__file__)


@pytest.mark.parametrize("driver", ["psycopg2", "psycopg"])
def test_a_query_on_a_thread_the_app_started_names_its_line(driver):
    db = database(driver)
    marker = f"m_{uuid.uuid4().hex}"

    def load():
        # Peewee keeps one connection per thread, so this thread opens its own.
        with db.connection_context():
            db.execute_sql(f"SELECT 1 AS {marker}")  # site: thread

    thread = threading.Thread(target=load)
    thread.start()
    thread.join()
    db.close()
    tags = stored_tags(f"%{marker}%")
    assert tags["file"] == site(HERE, "thread", "db.execute_sql")
    assert tags["func_name"] == qualname(load)


def run_async(work):
    """Runs `work(db)` on a fresh asyncio database, inside a new event loop."""
    pytest.importorskip("asyncpg")
    from playhouse.pwasyncio import AsyncPostgresqlDatabase

    name, params = connect_params()

    async def main():
        # Built inside the loop: on Python 3.9 its asyncio.Lock binds to the current loop.
        db = instrument(AsyncPostgresqlDatabase(name, **params))
        try:
            return await work(db)
        finally:
            await db.close_pool()

    return asyncio.run(main())


@needs_pwasyncio
def test_a_query_after_a_real_suspension_in_a_task_names_its_line():
    marker = f"m_{uuid.uuid4().hex}"

    async def load(db):
        # A timer, not an already-resolved future: the task really leaves the loop here.
        await asyncio.sleep(0.01)
        await db.aexecute_sql(f"SELECT 1 AS {marker}")  # site: after-sleep

    async def work(db):
        await asyncio.create_task(load(db))

    run_async(work)
    tags = stored_tags(f"%{marker}%")
    assert tags["file"] == site(HERE, "after-sleep", "db.aexecute_sql")
    assert tags["func_name"] == qualname(load)


@needs_pwasyncio
def test_concurrent_tasks_each_name_their_own_line():
    marker = f"m_{uuid.uuid4().hex}"

    async def orders(db, both_started):
        both_started.set()
        await db.aexecute_sql(f"SELECT 1 AS {marker}_orders")  # site: task-orders

    async def carts(db, both_started):
        await both_started.wait()
        await db.aexecute_sql(f"SELECT 1, 2 AS {marker}_carts")  # site: task-carts

    async def work(db):
        both_started = asyncio.Event()
        await asyncio.gather(orders(db, both_started), carts(db, both_started))

    run_async(work)
    orders_tags = stored_tags(f"%{marker}_orders%")
    carts_tags = stored_tags(f"%{marker}_carts%")
    assert orders_tags["file"] == site(HERE, "task-orders", "db.aexecute_sql")
    assert orders_tags["func_name"] == qualname(orders)
    assert carts_tags["file"] == site(HERE, "task-carts", "db.aexecute_sql")
    assert carts_tags["func_name"] == qualname(carts)


@needs_pwasyncio
def test_a_streamed_query_names_the_line_that_iterated_it():
    # pg_stat_statements does not record a query read through a cursor, so this reads
    # the text Postgres received from pg_stat_activity while the cursor is open.
    suffix = uuid.uuid4().hex[:12]

    class Note(peewee.Model):
        body = peewee.TextField()

        class Meta:
            table_name = f"note_{suffix}"

    async def bodies(db):
        received = []
        # A parameter, so the asyncpg connection rewrites %% to % in the comment too.
        async for note in db.iterate(Note.select().where(Note.body == "50%")):  # site: iterate
            received.append(text_received(f'%FROM "note_{suffix}"%'))
        return received

    async def work(db):
        Note.bind(db)
        async with db:
            await db.acreate_tables([Note])
            try:
                await db.run(Note.create, body="50%")
                return await bodies(db)
            finally:
                await db.adrop_tables([Note])

    [text] = run_async(work)
    assert "%%" not in text
    tags = read_tags(text)
    assert tags["file"] == site(HERE, "iterate", "async for")
    assert tags["func_name"] == qualname(bodies)
