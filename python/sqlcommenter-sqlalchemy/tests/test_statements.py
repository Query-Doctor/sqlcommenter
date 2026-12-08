"""Statement text shared between call sites: one SQL from two lines, prepared statements, pooled
connections, and a statement ending in `;`.

Needs SQLCOMMENTER_PG as in test_postgres.py.
"""
import asyncio
import os
import uuid

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from query_doctor_sqlcommenter_sqlalchemy import instrument

from .test_postgres import (  # noqa: F401
    PG,
    fresh_pg_stat_statements,
    qualname,
    read_tags,
    site,
    stored_tags,
)

pytestmark = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")
HERE = os.path.abspath(__file__)


def last_text_received(pid):
    """The last statement text Postgres received on backend `pid`, read from another connection."""
    with sa.create_engine(f"postgresql+psycopg2://{PG}").connect() as conn:
        return conn.exec_driver_sql(
            "SELECT query FROM pg_stat_activity WHERE pid = %(pid)s", {"pid": pid}
        ).scalar()


@pytest.mark.parametrize("driver", ["psycopg2", "psycopg"])
def test_the_same_sql_from_two_call_sites_sends_each_sites_own_text(driver):
    engine = instrument(sa.create_engine(f"postgresql+{driver}://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    # One Core construct, so SQLAlchemy's compiled cache serves both call sites.
    statement = sa.select(sa.literal_column("1").label(marker))

    def count_orders(conn):
        return conn.execute(statement).scalar()  # site: first-site

    def count_carts(conn):
        return conn.execute(statement).scalar()  # site: second-site

    with engine.connect() as conn:
        pid = conn.exec_driver_sql("SELECT pg_backend_pid()").scalar()
        count_orders(conn)
        first = read_tags(last_text_received(pid))
        count_carts(conn)
        second = read_tags(last_text_received(pid))
    assert (first["file"], first["func_name"]) == (site(HERE, "first-site", "conn.execute"), qualname(count_orders))
    assert (second["file"], second["func_name"]) == (site(HERE, "second-site", "conn.execute"), qualname(count_carts))
    # The comment does not change the queryid, and pg_stat_statements keeps the first
    # text it saw for a queryid (SPEC.md section 3), so only the first site is stored.
    assert stored_tags(marker)["file"] == first["file"]


def prepared_statements(conn, marker):
    """The statements prepared on `conn` whose text holds `marker`, this lookup aside."""
    return conn.execute(
        sa.text("SELECT statement FROM pg_prepared_statements WHERE statement LIKE :pattern"),
        {"pattern": f"%{marker}%"},
    ).scalars().all()


def test_psycopg_prepared_statements_keep_each_call_sites_text():
    # prepare_threshold=0 makes psycopg prepare every statement on first use.
    engine = instrument(
        sa.create_engine(f"postgresql+psycopg://{PG}", connect_args={"prepare_threshold": 0})
    )
    marker = f"m_{uuid.uuid4().hex}"
    statement = sa.select(sa.literal_column("1").label(marker)).where(sa.bindparam("v") > 0)

    def count_orders(conn):
        return conn.execute(statement, {"v": 1}).scalar()  # site: psycopg-first

    def count_carts(conn):
        return conn.execute(statement, {"v": 1}).scalar()  # site: psycopg-second

    with engine.connect() as conn:
        for _ in range(3):
            count_orders(conn)
            count_carts(conn)
        texts = prepared_statements(conn, marker)
    engine.dispose()
    assert sorted(read_tags(text)["file"] for text in texts) == sorted(
        [site(HERE, "psycopg-first", "conn.execute"), site(HERE, "psycopg-second", "conn.execute")]
    )


def test_asyncpg_prepared_statements_keep_each_call_sites_text():
    # SQLAlchemy's asyncpg dialect prepares every statement and caches it by text.
    marker = f"m_{uuid.uuid4().hex}"
    statement = sa.select(sa.literal_column("1").label(marker)).where(sa.bindparam("v", type_=sa.Integer) > 0)

    async def count_orders(conn):
        return (await conn.execute(statement, {"v": 1})).scalar()  # site: asyncpg-first

    async def count_carts(conn):
        return (await conn.execute(statement, {"v": 1})).scalar()  # site: asyncpg-second

    async def main():
        engine = instrument(create_async_engine(f"postgresql+asyncpg://{PG}"))
        async with engine.connect() as conn:
            for _ in range(3):
                await count_orders(conn)
                await count_carts(conn)
            texts = await conn.run_sync(prepared_statements, marker)
        await engine.dispose()
        return texts

    texts = asyncio.run(main())
    assert sorted(read_tags(text)["file"] for text in texts) == sorted(
        [site(HERE, "asyncpg-first", "await conn.execute"), site(HERE, "asyncpg-second", "await conn.execute")]
    )


def test_a_pooled_connection_reused_by_two_call_sites_tags_each_with_its_own_site():
    engine = instrument(sa.create_engine(f"postgresql+psycopg2://{PG}", pool_size=1, max_overflow=0))
    marker = f"m_{uuid.uuid4().hex}"

    def list_orders():
        with engine.connect() as conn:
            return conn.execute(sa.text(f"SELECT pg_backend_pid() AS {marker}_a")).scalar()  # site: pool-a

    def list_carts():
        with engine.connect() as conn:
            return conn.execute(sa.text(f"SELECT pg_backend_pid(), 1 AS {marker}_b")).scalar()  # site: pool-b

    assert list_orders() == list_carts()
    engine.dispose()
    a, b = stored_tags(f"{marker}_a"), stored_tags(f"{marker}_b")
    assert (a["file"], a["func_name"]) == (site(HERE, "pool-a", "conn.execute"), qualname(list_orders))
    assert (b["file"], b["func_name"]) == (site(HERE, "pool-b", "conn.execute"), qualname(list_carts))


@pytest.mark.parametrize("driver", ["psycopg2", "psycopg"])
def test_a_statement_ending_in_a_semicolon_keeps_its_tags(driver):
    engine = instrument(sa.create_engine(f"postgresql+{driver}://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    with engine.connect() as conn:
        conn.exec_driver_sql(f"SELECT 1 AS {marker} ;  ")  # site: semicolon
    tags = stored_tags(marker)
    assert tags["file"] == site(HERE, "semicolon", "conn.exec_driver_sql")
    assert tags["func_name"] == qualname(test_a_statement_ending_in_a_semicolon_keeps_its_tags)
