"""End to end: the comment reaches Postgres and Query Doctor reads the call site from it."""
import asyncio
import os
import sys
import uuid

import psycopg
import pytest
from google.cloud.sqlcommenter.psycopg.extension import CommenterCursorFactory
from psycopg import sql

from .. import pg

pytestmark = pg.needs_pg
HERE = os.path.abspath(__file__)


@pytest.fixture
def conn():
    pg.reset()
    conn = psycopg.connect(autocommit=True, cursor_factory=CommenterCursorFactory(), **pg.connect_params())
    yield conn
    conn.close()


def assert_called_from(marker, line):
    stored = pg.recorded(f"%{marker}%")
    # A doubled %% left in the stored text would break URL decoding.
    assert "%%" not in stored
    assert pg.call_site(pg.read_tags(stored)["file"]) == (HERE, line)
    return stored


@pytest.mark.parametrize("params", [None, (), (1,)], ids=["no-params", "empty-params", "params"])
def test_execute_tags_the_call_site_and_keeps_a_single_percent(conn, params):
    marker = f"m_{uuid.uuid4().hex}"
    # psycopg reads %% as a literal % only when params is not None.
    literal = "'50%'" if params is None else "'50%%'"
    query = f"SELECT {literal} AS {marker}" + (", %s AS v" if params else "")
    line = sys._getframe().f_lineno + 1
    row = conn.cursor().execute(query, params).fetchone()
    assert row[0] == "50%"
    assert_called_from(marker, line)


def test_connection_execute_uses_the_cursor_factory(conn):
    marker = f"m_{uuid.uuid4().hex}"
    line = sys._getframe().f_lineno + 1
    assert conn.execute(f"SELECT '50%%' AS {marker} WHERE %s", (True,)).fetchone() == ("50%",)
    assert_called_from(marker, line)


def test_a_composed_statement_is_tagged(conn):
    marker = f"m_{uuid.uuid4().hex}"
    query = sql.SQL("SELECT '50%%' AS {}, %s AS v").format(sql.Identifier(marker))
    line = sys._getframe().f_lineno + 1
    assert conn.execute(query, (1,)).fetchone() == ("50%", 1)
    assert_called_from(marker, line)


def test_executemany_and_stream_are_tagged(conn):
    table = f"t_{uuid.uuid4().hex[:12]}"
    conn.execute(f"CREATE TEMP TABLE {table} (note text)")
    cur = conn.cursor()
    insert_line = sys._getframe().f_lineno + 1
    cur.executemany(f"INSERT INTO {table} (note) VALUES (%s)", [("5%",), ("6%",)])
    marker = f"m_{uuid.uuid4().hex}"
    stream_line = sys._getframe().f_lineno + 1
    notes = [row[0] for row in cur.stream(f"SELECT note AS {marker} FROM {table} ORDER BY note")]
    assert notes == ["5%", "6%"]
    assert pg.call_site(pg.read_tags(pg.recorded(f"INSERT INTO {table}%"))["file"]) == (HERE, insert_line)
    assert_called_from(marker, stream_line)


def test_a_server_cursor_is_tagged(conn):
    conn.server_cursor_factory = CommenterCursorFactory(base=psycopg.ServerCursor)
    marker = f"m_{uuid.uuid4().hex}"
    with conn.transaction(), conn.cursor(name="c") as cur:
        line = sys._getframe().f_lineno + 1
        cur.execute(f"SELECT '50%%' AS {marker} WHERE %s", (True,))
        assert cur.fetchall() == [("50%",)]
    assert_called_from(marker, line)


def test_an_async_cursor_names_the_awaiting_line():
    pg.reset()
    marker = f"m_{uuid.uuid4().hex}"

    async def app_code():
        conn = await psycopg.AsyncConnection.connect(
            cursor_factory=CommenterCursorFactory(base=psycopg.AsyncCursor), **pg.connect_params()
        )
        async with conn:
            cur = await conn.execute(f"SELECT '50%%' AS {marker} WHERE %s", (True,))
            return await cur.fetchone()

    assert asyncio.run(app_code()) == ("50%",)
    stored = assert_called_from(marker, app_code.__code__.co_firstlineno + 5)
    if sys.version_info >= (3, 11):
        assert pg.read_tags(stored)["func_name"].endswith("app_code")


def test_a_statement_that_already_ends_in_a_comment_is_left_alone(conn):
    marker = f"m_{uuid.uuid4().hex}"
    conn.execute(f"SELECT 1 AS {marker} /*app='mine'*/")
    assert pg.read_tags(pg.recorded(f"%{marker}%")) == {"app": "mine"}
