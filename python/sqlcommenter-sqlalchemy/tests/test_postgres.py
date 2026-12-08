"""End to end: the comment reaches Postgres and Query Doctor reads the call site from it.

Needs a Postgres with pg_stat_statements loaded. Set SQLCOMMENTER_PG to
`user:password@host:port/db`; without it these tests are skipped, unless
SQLCOMMENTER_REQUIRE_PG is set (see conftest.py).
"""
import asyncio
import os
import re
import sys
import uuid
from urllib.parse import unquote

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from query_doctor_sqlcommenter_sqlalchemy import instrument

PG = os.environ.get("SQLCOMMENTER_PG")
pytestmark = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")
HERE = os.path.abspath(__file__)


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


def recorded(engine_url, marker):
    with sa.create_engine(engine_url).connect() as conn:
        rows = conn.exec_driver_sql(
            "SELECT query FROM pg_stat_statements WHERE query LIKE %(m)s",
            {"m": f"%{marker}%"},
        ).all()
    assert len(rows) == 1, rows
    return rows[0][0]


SYNC_DRIVERS = ["psycopg2", "psycopg"]


def stored_tags(marker):
    """The tags of the one statement Postgres recorded whose text holds `marker`."""
    text = recorded(f"postgresql+psycopg2://{PG}", marker)
    # A doubled %% left in the stored text would break URL decoding.
    assert "%%" not in text
    return read_tags(text)


@pytest.fixture(autouse=True)
def fresh_pg_stat_statements():
    # queryid ignores column aliases, so without a reset a marker alias from an
    # earlier test can share an entry whose stored text is the earlier one.
    with sa.create_engine(f"postgresql+psycopg2://{PG}").connect() as conn:
        conn.exec_driver_sql("SELECT pg_stat_statements_reset()")


@pytest.mark.parametrize("driver", SYNC_DRIVERS)
def test_a_sync_driver_tags_the_call_site(driver):
    engine = instrument(sa.create_engine(f"postgresql+{driver}://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    with engine.connect() as conn:
        line = sys._getframe().f_lineno + 1
        conn.execute(sa.text(f"SELECT '50%' AS {marker}, :v AS v"), {"v": 1})
    tags = read_tags(recorded(f"postgresql+psycopg2://{PG}", marker))
    assert call_site(tags["file"]) == (HERE, line)
    assert tags["db_driver"] == "sqlalchemy"
    assert tags["func_name"].endswith("test_a_sync_driver_tags_the_call_site")


@pytest.mark.parametrize("driver", SYNC_DRIVERS)
def test_a_statement_sent_without_parameters_keeps_a_single_percent(driver):
    # With no_parameters the driver gets no parameters and so does no %-formatting:
    # a doubled %% would reach Postgres as written and break URL decoding.
    engine = instrument(sa.create_engine(f"postgresql+{driver}://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    with engine.connect().execution_options(no_parameters=True) as conn:
        line = sys._getframe().f_lineno + 1
        value = conn.exec_driver_sql(f"SELECT '50%' AS {marker}").scalar()
    assert value == "50%"
    query = recorded(f"postgresql+psycopg2://{PG}", marker)
    assert "%%" not in query
    assert call_site(read_tags(query)["file"]) == (HERE, line)


@pytest.mark.parametrize("driver", SYNC_DRIVERS)
def test_executemany_is_tagged(driver):
    engine = instrument(sa.create_engine(f"postgresql+{driver}://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    table = sa.Table(marker, sa.MetaData(), sa.Column("id", sa.Integer), sa.Column("note", sa.Text))
    with engine.begin() as conn:
        table.create(conn)
        line = sys._getframe().f_lineno + 1
        conn.execute(table.insert(), [{"id": i, "note": "5%"} for i in range(3)])
        assert conn.execute(sa.select(sa.func.count()).select_from(table)).scalar() == 3
        table.drop(conn)
    with sa.create_engine(f"postgresql+psycopg2://{PG}").connect() as conn:
        texts = [
            q for (q,) in conn.exec_driver_sql(
                "SELECT query FROM pg_stat_statements WHERE query LIKE %(m)s",
                {"m": f"INSERT INTO {marker}%"},
            )
        ]
    assert texts and all(call_site(read_tags(q)["file"]) == (HERE, line) for q in texts)


def test_the_async_driver_tags_the_call_site():
    marker = f"m_{uuid.uuid4().hex}"

    async def app_code(conn):
        await conn.execute(sa.text(f"SELECT '50%' AS {marker}, CAST(:v AS int) AS v"), {"v": 1})

    async def main():
        engine = instrument(create_async_engine(f"postgresql+asyncpg://{PG}"))
        async with engine.connect() as conn:
            await app_code(conn)
        await engine.dispose()

    asyncio.run(main())
    tags = read_tags(recorded(f"postgresql+psycopg2://{PG}", marker))
    expected_line = app_code.__code__.co_firstlineno + 1
    assert call_site(tags["file"]) == (HERE, expected_line)
    assert tags["func_name"].endswith("app_code")


def test_a_statement_that_already_ends_in_a_comment_is_left_alone():
    engine = instrument(sa.create_engine(f"postgresql+psycopg2://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    with engine.connect() as conn:
        conn.exec_driver_sql(f"SELECT 1 AS {marker} /*app='mine'*/")
    assert read_tags(recorded(f"postgresql+psycopg2://{PG}", marker)) == {"app": "mine"}


def test_an_orm_lazy_load_tags_the_attribute_access():
    from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, relationship

    suffix = uuid.uuid4().hex[:12]

    class Base(DeclarativeBase):
        pass

    class Customer(Base):
        __tablename__ = f"customer_{suffix}"
        id: Mapped[int] = mapped_column(primary_key=True)
        name: Mapped[str]

    class Order(Base):
        __tablename__ = f"order_{suffix}"
        id: Mapped[int] = mapped_column(primary_key=True)
        customer_id: Mapped[int] = mapped_column(sa.ForeignKey(Customer.id))
        customer: Mapped[Customer] = relationship(lazy="select")

    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    Base.metadata.create_all(engine)
    try:
        with Session(engine) as session:
            session.add(Order(id=1, customer=Customer(id=1, name="a")))
            session.commit()
        with Session(engine) as session:
            query_line = sys._getframe().f_lineno + 1
            order = session.scalars(sa.select(Order)).one()
            load_line = sys._getframe().f_lineno + 1
            assert order.customer.name == "a"

        select_text = recorded(f"postgresql+psycopg2://{PG}", f"FROM order_{suffix}")
        load_text = recorded(f"postgresql+psycopg2://{PG}", f"FROM customer_{suffix}")
        assert call_site(read_tags(select_text)["file"]) == (HERE, query_line)
        load_file = read_tags(load_text)["file"]
        assert call_site(load_file) == (HERE, load_line)
        assert read_tags(load_text)["func_name"] == qualname(test_an_orm_lazy_load_tags_the_attribute_access)
        if sys.version_info >= (3, 11):
            # The column of `order.customer`, counted from 1 like the Node packages.
            line_text = open(HERE).read().splitlines()[load_line - 1]
            assert load_file.endswith(f":{line_text.index('order.customer') + 1}")
    finally:
        Base.metadata.drop_all(engine)
