"""End to end: the comment reaches Postgres and Query Doctor reads the call site from it."""
import asyncio
import os
import sys
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor

import psycopg
import pytest
from query_doctor_sqlcommenter.psycopg.extension import CommenterCursorFactory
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
    pg.assert_site(
        pg.read_tags(stored), HERE, app_code.__code__.co_firstlineno + 5, at="await conn.execute",
        func_name="test_an_async_cursor_names_the_awaiting_line.<locals>.app_code",
    )


def test_a_statement_that_already_ends_in_a_comment_is_left_alone(conn):
    marker = f"m_{uuid.uuid4().hex}"
    conn.execute(f"SELECT 1 AS {marker} /*app='mine'*/")
    assert pg.read_tags(pg.recorded(f"%{marker}%")) == {"app": "mine"}


def select_marker(conn, marker):
    return conn.execute(f"SELECT 1 AS {marker} WHERE %s", (True,)).fetchone()


def assert_selected_by(stored_or_tags, function, func_name=None):
    tags = pg.read_tags(stored_or_tags) if isinstance(stored_or_tags, str) else stored_or_tags
    pg.assert_site(tags, HERE, pg.line_of(function, "conn.execute"), at="conn.execute",
                   func_name=func_name or function.__qualname__)


def select_in_a_transaction_block(conn, marker):
    with conn.transaction():
        return conn.execute(f"SELECT 1 AS {marker} WHERE %s", (True,)).fetchone()


def select_in_a_savepoint(conn, marker):
    with conn.transaction():
        with conn.transaction():
            return conn.execute(f"SELECT 1 AS {marker} WHERE %s", (True,)).fetchone()


def insert_then_commit(conn, table):
    conn.execute(f"INSERT INTO {table} (note) VALUES (%s)", ("50%",))
    conn.commit()


def test_a_query_in_a_transaction_block_names_its_line(conn):
    marker = f"m_{uuid.uuid4().hex}"
    assert select_in_a_transaction_block(conn, marker) == (1,)
    assert_selected_by(pg.recorded(f"%{marker}%"), select_in_a_transaction_block)


def test_a_query_in_a_savepoint_names_its_line(conn):
    marker = f"m_{uuid.uuid4().hex}"
    assert select_in_a_savepoint(conn, marker) == (1,)
    assert_selected_by(pg.recorded(f"%{marker}%"), select_in_a_savepoint)
    # psycopg sends SAVEPOINT itself, not through the cursor, so it carries no tags.
    assert pg.recorded("SAVEPOINT %") == "SAVEPOINT $1"


def test_a_write_committed_without_autocommit_names_its_line():
    pg.reset()
    table = f"t_{uuid.uuid4().hex[:12]}"
    pg.execute(f"CREATE TABLE {table} (note text)")
    try:
        with psycopg.connect(cursor_factory=CommenterCursorFactory(), **pg.connect_params()) as conn:
            insert_then_commit(conn, table)
        assert pg._run(f"SELECT note FROM {table}") == [("50%",)]
        assert_selected_by(pg.recorded(f"INSERT INTO {table}%"), insert_then_commit)
    finally:
        pg.execute(f"DROP TABLE {table}")


def select_on_a_thread_the_app_starts(conn, marker):
    def work():
        return conn.execute(f"SELECT 1 AS {marker} WHERE %s", (True,)).fetchone()

    with ThreadPoolExecutor(max_workers=1) as executor:
        return executor.submit(work).result()


def test_a_query_on_a_thread_the_app_started_names_the_line_on_that_thread(conn):
    marker = f"m_{uuid.uuid4().hex}"
    assert select_on_a_thread_the_app_starts(conn, marker) == (1,)
    assert_selected_by(
        pg.recorded(f"%{marker}%"), select_on_a_thread_the_app_starts,
        func_name="select_on_a_thread_the_app_starts.<locals>.work",
    )


class SpyCursor(psycopg.Cursor):
    """Records each statement as the driver receives it, after the commenter cursor tagged it."""

    sent = []

    def execute(self, query, params=None, *args, **kwargs):
        # psycopg turns `%%` into `%` when it has parameters to merge.
        SpyCursor.sent.append(query.replace("%%", "%") if params is not None else query)
        return super().execute(query, params, *args, **kwargs)


def select_from_the_first_site(conn, marker, **kwargs):
    return conn.execute(f"SELECT 1 AS {marker} WHERE %s", (True,), **kwargs).fetchone()


def select_from_the_second_site(conn, marker, **kwargs):
    return conn.execute(f"SELECT 1 AS {marker} WHERE %s", (True,), **kwargs).fetchone()


@pytest.fixture
def spied():
    pg.reset()
    SpyCursor.sent = []
    conn = psycopg.connect(
        autocommit=True, cursor_factory=CommenterCursorFactory(base=SpyCursor), **pg.connect_params()
    )
    yield conn
    conn.close()


def test_the_same_sql_from_two_call_sites_is_sent_with_each_ones_line(spied):
    marker = f"m_{uuid.uuid4().hex}"
    select_from_the_first_site(spied, marker)
    select_from_the_second_site(spied, marker)
    assert len(SpyCursor.sent) == 2
    assert_selected_by(SpyCursor.sent[0], select_from_the_first_site)
    assert_selected_by(SpyCursor.sent[1], select_from_the_second_site)
    # pg_stat_statements keeps the first text it sees per statement (SPEC.md 3), so the
    # second call site is counted under the first one's tags.
    assert_selected_by(pg.recorded(f"%{marker}%"), select_from_the_first_site)


def test_prepared_statements_are_kept_apart_per_call_site(conn):
    marker = f"m_{uuid.uuid4().hex}"
    for _ in range(2):
        select_from_the_first_site(conn, marker, prepare=True)
        select_from_the_second_site(conn, marker, prepare=True)
    rows = conn.execute(
        "SELECT statement FROM pg_prepared_statements WHERE statement LIKE %s ORDER BY prepare_time",
        (f"%{marker}%",),
    ).fetchall()
    # psycopg keys its prepared statements by the text it sends, comment included.
    assert len(rows) == 2, rows
    assert_selected_by(rows[0][0], select_from_the_first_site)
    assert_selected_by(rows[1][0], select_from_the_second_site)


def test_a_pooled_connection_reused_by_two_call_sites_tags_each_with_its_own_line():
    psycopg_pool = pytest.importorskip("psycopg_pool")
    pg.reset()
    marker = f"m_{uuid.uuid4().hex}"
    kwargs = dict(autocommit=True, cursor_factory=CommenterCursorFactory(), **pg.connect_params())
    # One connection, so the second checkout gets the one the first returned.
    with psycopg_pool.ConnectionPool(min_size=1, max_size=1, kwargs=kwargs) as pool:
        with pool.connection() as conn:
            first_pid = conn.info.backend_pid
            select_from_the_first_site(conn, marker)
        assert_selected_by(pg.recorded(f"%{marker}%"), select_from_the_first_site)
        # pg_stat_statements would keep the first site's text for the second one's query.
        pg.reset()
        with pool.connection() as conn:
            second_pid = conn.info.backend_pid
            select_from_the_second_site(conn, marker)
        assert_selected_by(pg.recorded(f"%{marker}%"), select_from_the_second_site)
    assert first_pid == second_pid


def test_the_comment_goes_before_a_trailing_semicolon(conn):
    marker = f"m_{uuid.uuid4().hex}"
    line = sys._getframe().f_lineno + 1
    conn.execute(f"SELECT 1 AS {marker};")
    stored = pg.recorded(f"%{marker}%")
    # With the comment after the `;`, Postgres would store the statement without it.
    assert stored.startswith(f"SELECT $1 AS {marker}/*")
    pg.assert_site(
        pg.read_tags(stored), HERE, line, at="conn.execute",
        func_name="test_the_comment_goes_before_a_trailing_semicolon",
    )


def test_a_query_with_no_app_frame_has_no_file():
    pg.reset()
    marker = f"m_{uuid.uuid4().hex}"
    factory = CommenterCursorFactory(with_db_driver=True)
    with psycopg.connect(autocommit=True, cursor_factory=factory, **pg.connect_params()) as conn:
        # The thread runs the cursor's own execute: psycopg and threading frames only.
        thread = threading.Thread(target=conn.cursor().execute, args=(f"SELECT 1 AS {marker}",))
        thread.start()
        thread.join()
    assert pg.read_tags(pg.recorded(f"%{marker}%")) == {"db_driver": f"psycopg:{psycopg.__version__}"}
