"""End to end: the comment reaches Postgres and Query Doctor reads the call site from it."""
import os
import sys
import uuid

import psycopg2
import psycopg2.extras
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
