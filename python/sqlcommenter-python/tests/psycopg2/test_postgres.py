"""End to end: the comment reaches Postgres and Query Doctor reads the call site from it."""
import os
import sys
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor

import psycopg2
import psycopg2.extras
import psycopg2.pool
import pytest
from query_doctor_sqlcommenter.psycopg2.extension import CommenterCursorFactory

from .. import pg

pytestmark = pg.needs_pg
HERE = os.path.abspath(__file__)


@pytest.fixture
def conn():
    pg.reset()
    conn = psycopg2.connect(cursor_factory=CommenterCursorFactory(), **pg.connect_params())
    yield conn
    conn.close()


@pytest.mark.parametrize("args", [None, (), (1,)], ids=["no-args", "empty-args", "args"])
def test_execute_tags_the_call_site_and_keeps_a_single_percent(conn, args):
    marker = f"m_{uuid.uuid4().hex}"
    # psycopg2 reads %% as a literal % only when it formats, that is when args is not None.
    literal = "'50%'" if args is None else "'50%%'"
    sql = f"SELECT {literal} AS {marker}" + (", %s AS v" if args else "")
    cur = conn.cursor()
    line = sys._getframe().f_lineno + 1
    cur.execute(sql, args)
    assert cur.fetchone()[0] == "50%"
    stored = pg.recorded(f"%{marker}%")
    # A doubled %% left in the stored text would break URL decoding.
    assert "%%" not in stored
    tags = pg.read_tags(stored)
    assert pg.call_site(tags["file"]) == (HERE, line)
    assert tags["func_name"] == "test_execute_tags_the_call_site_and_keeps_a_single_percent"


def test_executemany_is_tagged(conn):
    table = f"t_{uuid.uuid4().hex[:12]}"
    cur = conn.cursor()
    cur.execute(f"CREATE TEMP TABLE {table} (note text)")
    line = sys._getframe().f_lineno + 1
    cur.executemany(f"INSERT INTO {table} (note) VALUES (%s)", [("5%",), ("6%",)])
    stored = pg.recorded(f"INSERT INTO {table}%")
    assert "%%" not in stored
    assert pg.call_site(pg.read_tags(stored)["file"]) == (HERE, line)


def test_a_cursor_class_from_extras_can_be_the_base(conn):
    marker = f"m_{uuid.uuid4().hex}"
    cur = conn.cursor(cursor_factory=CommenterCursorFactory(base=psycopg2.extras.RealDictCursor))
    line = sys._getframe().f_lineno + 1
    cur.execute(f"SELECT 1 AS {marker}")
    assert cur.fetchone() == {marker: 1}
    assert pg.call_site(pg.read_tags(pg.recorded(f"%{marker}%"))["file"]) == (HERE, line)


def test_a_statement_that_already_ends_in_a_comment_is_left_alone(conn):
    marker = f"m_{uuid.uuid4().hex}"
    conn.cursor().execute(f"SELECT 1 AS {marker} /*app='mine'*/")
    assert pg.read_tags(pg.recorded(f"%{marker}%")) == {"app": "mine"}


def select_marker(cur, marker):
    cur.execute(f"SELECT 1 AS {marker} WHERE %s", (True,))
    return cur.fetchone()


def assert_selected_by(text, function=select_marker, func_name="select_marker"):
    pg.assert_site(
        pg.read_tags(text), HERE, pg.line_of(function, "cur.execute"), at="cur.execute", func_name=func_name,
    )


def select_in_a_transaction_block(conn, marker):
    # psycopg2's `with conn` commits the transaction when the block ends.
    with conn, conn.cursor() as cur:
        cur.execute(f"SELECT 1 AS {marker} WHERE %s", (True,))
        return cur.fetchone()


def insert_then_commit(conn, table):
    cur = conn.cursor()
    cur.execute(f"INSERT INTO {table} (note) VALUES (%s)", ("50%",))
    conn.commit()


# A savepoint (scenario 2) does not apply: psycopg2 has no savepoint API, only SAVEPOINT sent as SQL.


def test_a_query_in_a_transaction_block_names_its_line(conn):
    marker = f"m_{uuid.uuid4().hex}"
    assert select_in_a_transaction_block(conn, marker) == (1,)
    assert_selected_by(pg.recorded(f"%{marker}%"), select_in_a_transaction_block, "select_in_a_transaction_block")


def test_a_write_committed_without_autocommit_names_its_line(conn):
    table = f"t_{uuid.uuid4().hex[:12]}"
    pg.execute(f"CREATE TABLE {table} (note text)")
    try:
        insert_then_commit(conn, table)
        assert pg._run(f"SELECT note FROM {table}") == [("50%",)]
        assert_selected_by(pg.recorded(f"INSERT INTO {table}%"), insert_then_commit, "insert_then_commit")
    finally:
        pg.execute(f"DROP TABLE {table}")


def select_on_a_thread_the_app_starts(conn, marker):
    def work():
        cur = conn.cursor()
        cur.execute(f"SELECT 1 AS {marker} WHERE %s", (True,))
        return cur.fetchone()

    with ThreadPoolExecutor(max_workers=1) as executor:
        return executor.submit(work).result()


def test_a_query_on_a_thread_the_app_started_names_the_line_on_that_thread(conn):
    marker = f"m_{uuid.uuid4().hex}"
    assert select_on_a_thread_the_app_starts(conn, marker) == (1,)
    assert_selected_by(
        pg.recorded(f"%{marker}%"), select_on_a_thread_the_app_starts,
        "select_on_a_thread_the_app_starts.<locals>.work",
    )


def select_from_the_first_site(cur, marker):
    cur.execute(f"SELECT 1 AS {marker} WHERE %s", (True,))
    return cur.query.decode()


def select_from_the_second_site(cur, marker):
    cur.execute(f"SELECT 1 AS {marker} WHERE %s", (True,))
    return cur.query.decode()


def test_the_same_sql_from_two_call_sites_is_sent_with_each_ones_line(conn):
    marker = f"m_{uuid.uuid4().hex}"
    cur = conn.cursor()
    # cursor.query is the text psycopg2 sent, parameters merged in.
    first = select_from_the_first_site(cur, marker)
    second = select_from_the_second_site(cur, marker)
    assert_selected_by(first, select_from_the_first_site, "select_from_the_first_site")
    assert_selected_by(second, select_from_the_second_site, "select_from_the_second_site")
    # pg_stat_statements keeps the first text it sees per statement (SPEC.md 3), so the
    # second call site is counted under the first one's tags.
    assert_selected_by(pg.recorded(f"%{marker}%"), select_from_the_first_site, "select_from_the_first_site")


# Prepared statements (scenario 6) do not apply: psycopg2 merges parameters client-side and never prepares.


def test_a_pooled_connection_reused_by_two_call_sites_tags_each_with_its_own_line():
    pg.reset()
    marker = f"m_{uuid.uuid4().hex}"
    # One connection, so the second checkout gets the one the first returned.
    pool = psycopg2.pool.SimpleConnectionPool(1, 1, cursor_factory=CommenterCursorFactory(), **pg.connect_params())
    try:
        conn = pool.getconn()
        first_pid = conn.get_backend_pid()
        select_from_the_first_site(conn.cursor(), marker)
        pool.putconn(conn)
        stored = pg.recorded(f"%{marker}%")
        assert_selected_by(stored, select_from_the_first_site, "select_from_the_first_site")
        # pg_stat_statements would keep the first site's text for the second one's query.
        pg.reset()
        conn = pool.getconn()
        second_pid = conn.get_backend_pid()
        select_from_the_second_site(conn.cursor(), marker)
        pool.putconn(conn)
        stored = pg.recorded(f"%{marker}%")
        assert_selected_by(stored, select_from_the_second_site, "select_from_the_second_site")
    finally:
        pool.closeall()
    assert first_pid == second_pid


def test_the_comment_goes_before_a_trailing_semicolon(conn):
    marker = f"m_{uuid.uuid4().hex}"
    cur = conn.cursor()
    line = sys._getframe().f_lineno + 1
    cur.execute(f"SELECT 1 AS {marker};")
    stored = pg.recorded(f"%{marker}%")
    # With the comment after the `;`, Postgres would store the statement without it.
    assert stored.startswith(f"SELECT $1 AS {marker}/*")
    pg.assert_site(
        pg.read_tags(stored), HERE, line, at="cur.execute",
        func_name="test_the_comment_goes_before_a_trailing_semicolon",
    )


def test_a_query_with_no_app_frame_has_no_file():
    pg.reset()
    marker = f"m_{uuid.uuid4().hex}"
    conn = psycopg2.connect(cursor_factory=CommenterCursorFactory(with_db_driver=True), **pg.connect_params())
    try:
        conn.autocommit = True
        # The thread runs the cursor's own execute: psycopg2 and threading frames only.
        thread = threading.Thread(target=conn.cursor().execute, args=(f"SELECT 1 AS {marker}",))
        thread.start()
        thread.join()
    finally:
        conn.close()
    assert pg.read_tags(pg.recorded(f"%{marker}%")) == {"db_driver": f"psycopg2:{psycopg2.__version__}"}
