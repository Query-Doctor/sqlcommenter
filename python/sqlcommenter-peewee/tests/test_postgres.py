"""End to end: the comment reaches Postgres and Query Doctor reads the call site from it.

Needs a Postgres with pg_stat_statements loaded. Set SQLCOMMENTER_PG to
`user:password@host:port/db`; without it these tests are skipped, unless
SQLCOMMENTER_REQUIRE_PG is set (see conftest.py).
"""
import asyncio
import importlib.util
import os
import re
import shutil
import sys
import tempfile
import uuid
from urllib.parse import unquote

import peewee
import psycopg2
import pytest
from playhouse.pool import PooledPostgresqlDatabase
from playhouse.postgres_ext import PostgresqlExtDatabase, ServerSide

from query_doctor_sqlcommenter_peewee import instrument

PG = os.environ.get("SQLCOMMENTER_PG")
pytestmark = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")
HERE = os.path.abspath(__file__)
PEEWEE_4 = int(peewee.__version__.split(".")[0]) >= 4


def connect_params():
    match = re.fullmatch(r"([^:]+):([^@]*)@([^:]+):(\d+)/(.+)", PG)
    user, password, host, port, database = match.groups()
    return database, {"user": user, "password": password, "host": host, "port": int(port)}


def database(driver, cls=peewee.PostgresqlDatabase):
    name, params = connect_params()
    if driver == "psycopg":
        if PEEWEE_4:
            params["prefer_psycopg3"] = True
        else:
            from playhouse.psycopg3_ext import Psycopg3Database

            cls = Psycopg3Database
    db = instrument(cls(name, **params))
    # Both drivers are installed; make sure this is the one the test is named for.
    assert type(db.connection()).__module__.split(".")[0] == driver
    return db


def read_tags(query_text):
    """Query Doctor's reading of a trailing SQLCommenter comment (core/src/sql/analyzer.ts)."""
    end = query_text.rstrip().rstrip(";").rstrip()
    assert end.endswith("*/"), query_text
    body = end[end.rindex("/*") + 2 : -2].strip()
    tags = {}
    for pair in body.split(","):
        key, value = pair.split("=")
        tags[unquote(key.replace("\\'", "'"))] = unquote(value.strip("'").replace("\\'", "'"))
    return tags


def call_site(file_tag):
    """Query Doctor's `callerPath` plus the line it strips off."""
    first = file_tag.split(";")[0].strip()
    match = re.search(r":(\d+)(?::\d+)?$", first)
    return first[: match.start()], int(match.group(1))


def site(path, marker, expression):
    """The `file` tag for a call to `expression` on the line of `path` ending in `# site: marker`.

    The column is where `expression` starts, counted from 1; Python before 3.11 has none.
    """
    lines = open(path).read().splitlines()
    [number] = [n for n, text in enumerate(lines, 1) if text.endswith(f"# site: {marker}")]
    location = f"{path}:{number}"
    if sys.version_info >= (3, 11):
        location += f":{lines[number - 1].index(expression) + 1}"
    return location


def qualname(function):
    """The func_name of a call inside `function`: Python before 3.11 knows only the bare name."""
    return function.__qualname__ if sys.version_info >= (3, 11) else function.__name__


def stored_tags(pattern):
    """The tags of the one statement Postgres recorded whose text matches the LIKE `pattern`."""
    text = recorded(pattern)
    # A doubled %% left in the stored text would break URL decoding.
    assert "%%" not in text
    return read_tags(text)


def recorded(pattern):
    name, params = connect_params()
    with psycopg2.connect(dbname=name, **params) as conn, conn.cursor() as cur:
        cur.execute("SELECT query FROM pg_stat_statements WHERE query LIKE %s", (pattern,))
        rows = cur.fetchall()
    assert len(rows) == 1, rows
    return rows[0][0]


@pytest.fixture(autouse=True)
def fresh_pg_stat_statements():
    # queryid ignores column aliases, so without a reset a marker alias from an
    # earlier test can share an entry whose stored text is the earlier one.
    name, params = connect_params()
    conn = psycopg2.connect(dbname=name, **params)
    try:
        conn.cursor().execute("SELECT pg_stat_statements_reset()")
    finally:
        conn.close()


DRIVERS = ["psycopg2", "psycopg"]


@pytest.mark.parametrize("driver", DRIVERS)
@pytest.mark.parametrize("params", [(), (1,)], ids=["no-params", "params"])
def test_execute_sql_tags_the_call_site_and_keeps_a_single_percent(driver, params):
    db = database(driver)
    marker = f"m_{uuid.uuid4().hex}"
    sql = f"SELECT '50%%' AS {marker}" + (", %s AS v" if params else "")
    line = sys._getframe().f_lineno + 1
    row = db.execute_sql(sql, params).fetchone()
    assert row[0] == "50%"
    query = recorded(f"%{marker}%")
    # A doubled %% left in the stored text would break URL decoding.
    assert "%%" not in query
    tags = read_tags(query)
    assert call_site(tags["file"]) == (HERE, line)
    assert tags["db_driver"] == "peewee"
    assert tags["func_name"].endswith("test_execute_sql_tags_the_call_site_and_keeps_a_single_percent")


@pytest.fixture
def shop(request):
    """Customer and Order models on a fresh pair of tables, bound to the requested database."""
    db = request.param() if callable(request.param) else database(request.param)
    suffix = uuid.uuid4().hex[:12]

    class Customer(peewee.Model):
        name = peewee.TextField()

        class Meta:
            database = db
            table_name = f"customer_{suffix}"

    class Order(peewee.Model):
        customer = peewee.ForeignKeyField(Customer)
        note = peewee.TextField()

        class Meta:
            database = db
            table_name = f"order_{suffix}"

    db.create_tables([Customer, Order])
    Order.create(customer=Customer.create(name="a"), note="5%")
    yield Customer, Order, suffix
    db.drop_tables([Order, Customer])
    db.close()


def pooled():
    name, params = connect_params()
    return instrument(PooledPostgresqlDatabase(name, max_connections=2, **params))


@pytest.mark.parametrize("shop", DRIVERS + [pooled], indirect=True, ids=DRIVERS + ["pooled"])
def test_a_lazy_foreign_key_load_names_the_line_that_touched_it(shop):
    Customer, Order, suffix = shop
    query_line = sys._getframe().f_lineno + 1
    order = Order.select().where(Order.note == "5%").get()
    load_line = sys._getframe().f_lineno + 1
    assert order.customer.name == "a"

    select_text = recorded(f"%FROM \"order_{suffix}\"%")
    load_text = recorded(f"%FROM \"customer_{suffix}\"%")
    assert call_site(read_tags(select_text)["file"]) == (HERE, query_line)
    load_file = read_tags(load_text)["file"]
    assert call_site(load_file) == (HERE, load_line)
    assert read_tags(load_text)["func_name"] == qualname(test_a_lazy_foreign_key_load_names_the_line_that_touched_it)
    if sys.version_info >= (3, 11):
        # The column of `order.customer`, counted from 1 like the Node packages.
        line_text = open(HERE).read().splitlines()[load_line - 1]
        assert load_file.endswith(f":{line_text.index('order.customer') + 1}")


@pytest.mark.parametrize("shop", DRIVERS, indirect=True)
def test_raw_sql_through_a_model_is_tagged(shop):
    Customer, _, suffix = shop
    line = sys._getframe().f_lineno + 1
    names = [c.name for c in Customer.raw(f'SELECT * FROM "customer_{suffix}" WHERE name = %s', "a")]
    assert names == ["a"]
    tags = read_tags(recorded(f"%FROM \"customer_{suffix}\" WHERE%"))
    assert call_site(tags["file"]) == (HERE, line)


@pytest.mark.parametrize(
    "shop",
    [lambda: database("psycopg2", PostgresqlExtDatabase), lambda: database("psycopg", PostgresqlExtDatabase)],
    indirect=True,
    ids=DRIVERS,
)
def test_a_server_side_cursor_is_tagged(shop):
    _, Order, suffix = shop
    with Order._meta.database.atomic():
        line = sys._getframe().f_lineno + 1
        notes = [o.note for o in ServerSide(Order.select())]
    assert notes == ["5%"]
    query = recorded(f"%FROM \"order_{suffix}\"%")
    assert call_site(read_tags(query)["file"]) == (HERE, line)


@pytest.mark.parametrize("shop", ["psycopg"], indirect=True)
def test_a_query_from_app_code_outside_tests_names_that_file(shop):
    Customer, _, suffix = shop
    # Not under pytest's tmp_path, whose directories are named after the test.
    app_dir = tempfile.mkdtemp(prefix="shopapp")
    app_file = os.path.join(app_dir, "orders.py")
    try:
        with open(app_file, "w") as f:
            f.write("def customer_names(Customer):\n    return [c.name for c in Customer.select()]\n")
        spec = importlib.util.spec_from_file_location("orders", app_file)
        orders = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(orders)
        assert orders.customer_names(Customer) == ["a"]
    finally:
        shutil.rmtree(app_dir)
    tags = read_tags(recorded(f"%FROM \"customer_{suffix}\"%"))
    assert call_site(tags["file"]) == (app_file, 2)
    assert tags["func_name"] == "customer_names"


def test_a_statement_that_already_ends_in_a_comment_is_left_alone():
    db = database("psycopg2")
    marker = f"m_{uuid.uuid4().hex}"
    db.execute_sql(f"SELECT 1 AS {marker} /*app='mine'*/")
    assert read_tags(recorded(f"%{marker}%")) == {"app": "mine"}


@pytest.mark.skipif(not PEEWEE_4, reason="playhouse.pwasyncio arrived in Peewee 4")
def test_the_asyncio_database_tags_the_awaiting_code():
    pytest.importorskip("asyncpg")
    from playhouse.pwasyncio import AsyncPostgresqlDatabase

    name, params = connect_params()
    suffix = uuid.uuid4().hex[:12]
    # Built inside the loop: on Python 3.9 its asyncio.Lock binds to the current loop.
    db = None

    class Customer(peewee.Model):
        name = peewee.TextField()

        class Meta:
            table_name = f"customer_{suffix}"

    async def app_code():
        return await db.list(Customer.select().where(Customer.name == "50%"))

    async def direct():
        return await db.aexecute_sql(f"SELECT '50%' AS m_{suffix}")

    async def main():
        nonlocal db
        db = instrument(AsyncPostgresqlDatabase(name, **params))
        Customer.bind(db)
        async with db:
            await db.acreate_tables([Customer])
            try:
                await db.run(Customer.create, name="50%")
                assert [c.name for c in await app_code()] == ["50%"]
                await direct()
            finally:
                await db.adrop_tables([Customer])
        await db.close_pool()

    asyncio.run(main())
    select_text = recorded(f"%FROM \"customer_{suffix}\" AS%")
    assert "%%" not in select_text
    tags = read_tags(select_text)
    assert call_site(tags["file"]) == (HERE, app_code.__code__.co_firstlineno + 1)
    assert tags["func_name"].endswith("app_code")
    direct_text = recorded(f"%m_{suffix}%")
    assert "%%" not in direct_text
    assert call_site(read_tags(direct_text)["file"]) == (HERE, direct.__code__.co_firstlineno + 1)
