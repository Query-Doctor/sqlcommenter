"""Statement text shared between call sites: one SQL from two lines, prepared statements, pooled
connections, and a statement ending in `;`.

Needs SQLCOMMENTER_PG as in test_postgres.py.
"""
import os
import uuid

import psycopg2
import pytest
from playhouse.pool import PooledPostgresqlDatabase

from query_doctor_sqlcommenter_peewee import instrument

from .test_postgres import (  # noqa: F401
    DRIVERS,
    PG,
    connect_params,
    database,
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
    name, params = connect_params()
    with psycopg2.connect(dbname=name, **params) as conn, conn.cursor() as cur:
        cur.execute("SELECT query FROM pg_stat_activity WHERE pid = %s", (pid,))
        return cur.fetchone()[0]


@pytest.mark.parametrize("driver", DRIVERS)
def test_the_same_sql_from_two_call_sites_sends_each_sites_own_text(driver):
    db = database(driver)
    marker = f"m_{uuid.uuid4().hex}"
    sql = f"SELECT 1 AS {marker}"

    def count_orders():
        return db.execute_sql(sql).fetchone()  # site: first-site

    def count_carts():
        return db.execute_sql(sql).fetchone()  # site: second-site

    pid = db.execute_sql("SELECT pg_backend_pid()").fetchone()[0]
    count_orders()
    first = read_tags(last_text_received(pid))
    count_carts()
    second = read_tags(last_text_received(pid))
    db.close()
    assert (first["file"], first["func_name"]) == (site(HERE, "first-site", "db.execute_sql"), qualname(count_orders))
    assert (second["file"], second["func_name"]) == (site(HERE, "second-site", "db.execute_sql"), qualname(count_carts))
    # The comment does not change the queryid, and pg_stat_statements keeps the first
    # text it saw for a queryid (SPEC.md section 3), so only the first site is stored.
    assert stored_tags(f"%{marker}%")["file"] == first["file"]


def prepared_statements(db, marker):
    """The statements prepared on `db`'s connection whose text holds `marker`, this lookup aside."""
    cursor = db.execute_sql(
        "SELECT statement FROM pg_prepared_statements WHERE statement LIKE %s", (f"%{marker}%",)
    )
    return [text for (text,) in cursor.fetchall()]


def test_psycopg_prepared_statements_keep_each_call_sites_text():
    # psycopg2 has no prepared statements; Peewee goes through no other cache.
    db = database("psycopg")
    # 0 makes psycopg prepare every statement on first use.
    db.connection().prepare_threshold = 0
    marker = f"m_{uuid.uuid4().hex}"
    sql = f"SELECT 1 AS {marker} WHERE %s > 0"

    def count_orders():
        return db.execute_sql(sql, (1,)).fetchone()  # site: psycopg-first

    def count_carts():
        return db.execute_sql(sql, (1,)).fetchone()  # site: psycopg-second

    for _ in range(3):
        count_orders()
        count_carts()
    texts = prepared_statements(db, marker)
    db.close()
    assert sorted(read_tags(text)["file"] for text in texts) == sorted(
        [site(HERE, "psycopg-first", "db.execute_sql"), site(HERE, "psycopg-second", "db.execute_sql")]
    )


def test_a_pooled_connection_reused_by_two_call_sites_tags_each_with_its_own_site():
    name, params = connect_params()
    db = instrument(PooledPostgresqlDatabase(name, max_connections=1, **params))
    marker = f"m_{uuid.uuid4().hex}"

    def list_orders():
        with db.connection_context():
            return db.execute_sql(f"SELECT pg_backend_pid() AS {marker}_a").fetchone()[0]  # site: pool-a

    def list_carts():
        with db.connection_context():
            return db.execute_sql(f"SELECT pg_backend_pid(), 1 AS {marker}_b").fetchone()[0]  # site: pool-b

    # The pool holds one connection, so the second checkout reuses the first one's.
    assert list_orders() == list_carts()
    db.close_all()
    a, b = stored_tags(f"%{marker}_a%"), stored_tags(f"%{marker}_b%")
    assert (a["file"], a["func_name"]) == (site(HERE, "pool-a", "db.execute_sql"), qualname(list_orders))
    assert (b["file"], b["func_name"]) == (site(HERE, "pool-b", "db.execute_sql"), qualname(list_carts))


@pytest.mark.parametrize("driver", DRIVERS)
def test_a_statement_ending_in_a_semicolon_keeps_its_tags(driver):
    db = database(driver)
    marker = f"m_{uuid.uuid4().hex}"
    db.execute_sql(f"SELECT '50%%' AS {marker} ;  ")  # site: semicolon
    db.close()
    tags = stored_tags(f"%{marker}%")
    assert tags["file"] == site(HERE, "semicolon", "db.execute_sql")
    assert tags["func_name"] == qualname(test_a_statement_ending_in_a_semicolon_keeps_its_tags)
