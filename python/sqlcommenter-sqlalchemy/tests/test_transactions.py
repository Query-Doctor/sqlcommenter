"""Statements sent inside SQLAlchemy transactions and savepoints name the app line that sent them.

Needs SQLCOMMENTER_PG as in test_postgres.py.
"""
import asyncio
import os
import sys
import uuid

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from query_doctor_sqlcommenter_sqlalchemy import instrument

from .test_postgres import PG, fresh_pg_stat_statements, qualname, site, stored_tags  # noqa: F401

pytestmark = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")
HERE = os.path.abspath(__file__)


@pytest.fixture
def notes():
    """A `Note` model on a fresh table, and a psycopg engine that tags its statements."""
    suffix = uuid.uuid4().hex[:12]

    class Base(DeclarativeBase):
        pass

    class Note(Base):
        __tablename__ = f"note_{suffix}"
        id: Mapped[int] = mapped_column(primary_key=True)
        body: Mapped[str]

    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    Base.metadata.create_all(engine)
    yield engine, Note
    Base.metadata.drop_all(engine)
    engine.dispose()


def test_a_query_in_an_engine_begin_block_names_its_line(notes):
    engine, Note = notes
    with engine.begin() as conn:
        conn.execute(sa.insert(Note).values(id=1, body="a"))  # site: engine-begin
    tags = stored_tags(f"INSERT INTO {Note.__tablename__}")
    assert tags["file"] == site(HERE, "engine-begin", "conn.execute")
    assert tags["func_name"] == qualname(test_a_query_in_an_engine_begin_block_names_its_line)


def test_a_query_in_a_session_begin_block_names_its_line(notes):
    engine, Note = notes
    with Session(engine) as session, session.begin():
        session.scalars(sa.select(Note).where(Note.body == "a")).all()  # site: session-begin
    tags = stored_tags(f"FROM {Note.__tablename__}")
    assert tags["file"] == site(HERE, "session-begin", "session.scalars")
    assert tags["func_name"] == qualname(test_a_query_in_a_session_begin_block_names_its_line)


def test_a_query_between_begin_and_commit_names_its_line(notes):
    engine, Note = notes
    with engine.connect() as conn:
        transaction = conn.begin()
        conn.execute(sa.insert(Note).values(id=1, body="a"))  # site: begin-commit
        transaction.commit()
    tags = stored_tags(f"INSERT INTO {Note.__tablename__}")
    assert tags["file"] == site(HERE, "begin-commit", "conn.execute")
    assert tags["func_name"] == qualname(test_a_query_between_begin_and_commit_names_its_line)


def test_a_write_flushed_at_commit_names_the_commit_line(notes):
    # The Session buffers `add` and sends the INSERT from inside `commit`; the `add`
    # line is no longer on the stack then, so the commit line is the app frame that sent it.
    engine, Note = notes
    with Session(engine) as session:
        session.add(Note(id=1, body="a"))
        session.commit()  # site: flush-at-commit
    tags = stored_tags(f"INSERT INTO {Note.__tablename__}")
    assert tags["file"] == site(HERE, "flush-at-commit", "session.commit")
    assert tags["func_name"] == qualname(test_a_write_flushed_at_commit_names_the_commit_line)


def test_a_write_flushed_at_the_end_of_a_session_begin_block_names_the_with_line(notes):
    engine, Note = notes
    with Session(engine) as session, session.begin():  # site: flush-at-exit
        session.add(Note(id=1, body="a"))  # site: end-of-block
    tags = stored_tags(f"INSERT INTO {Note.__tablename__}")
    # The flush runs from the block's __exit__. Python 3.10 and later place that call on
    # the `with` line, at the manager that exits; Python 3.9 on the block's last line.
    if sys.version_info >= (3, 10):
        assert tags["file"] == site(HERE, "flush-at-exit", "session.begin")
    else:
        assert tags["file"] == site(HERE, "end-of-block", "session.add")
    assert tags["func_name"] == qualname(test_a_write_flushed_at_the_end_of_a_session_begin_block_names_the_with_line)


def test_a_query_inside_a_savepoint_names_its_line(notes):
    engine, Note = notes
    with engine.begin() as conn:
        with conn.begin_nested():
            conn.execute(sa.insert(Note).values(id=1, body="a"))  # site: savepoint
    tags = stored_tags(f"INSERT INTO {Note.__tablename__}")
    assert tags["file"] == site(HERE, "savepoint", "conn.execute")
    assert tags["func_name"] == qualname(test_a_query_inside_a_savepoint_names_its_line)


def test_queries_around_a_rolled_back_session_savepoint_name_their_lines(notes):
    engine, Note = notes
    with Session(engine) as session:
        savepoint = session.begin_nested()
        session.execute(sa.delete(Note).where(Note.id == 1))  # site: in-savepoint
        savepoint.rollback()
        session.execute(sa.update(Note).values(body="b"))  # site: after-savepoint
        session.commit()
    inside = stored_tags(f"DELETE FROM {Note.__tablename__}")
    after = stored_tags(f"UPDATE {Note.__tablename__}")
    assert inside["file"] == site(HERE, "in-savepoint", "session.execute")
    assert after["file"] == site(HERE, "after-savepoint", "session.execute")
    expected = qualname(test_queries_around_a_rolled_back_session_savepoint_name_their_lines)
    assert inside["func_name"] == after["func_name"] == expected


def test_an_async_session_transaction_names_the_awaiting_line(notes):
    _, Note = notes

    async def add_note(engine):
        async with AsyncSession(engine) as session, session.begin():
            await session.execute(sa.insert(Note).values(id=1, body="a"))  # site: async-begin

    async def main():
        engine = instrument(create_async_engine(f"postgresql+asyncpg://{PG}"))
        await add_note(engine)
        await engine.dispose()

    asyncio.run(main())
    tags = stored_tags(f"INSERT INTO {Note.__tablename__}")
    assert tags["file"] == site(HERE, "async-begin", "await session.execute")
    assert tags["func_name"] == qualname(add_note)


def test_a_function_run_by_run_sync_in_a_transaction_names_its_line(notes):
    _, Note = notes

    def add_note(conn):
        conn.execute(sa.insert(Note).values(id=1, body="a"))  # site: run-sync

    async def main():
        engine = instrument(create_async_engine(f"postgresql+asyncpg://{PG}"))
        async with engine.begin() as conn:
            await conn.run_sync(add_note)
        await engine.dispose()

    asyncio.run(main())
    tags = stored_tags(f"INSERT INTO {Note.__tablename__}")
    assert tags["file"] == site(HERE, "run-sync", "conn.execute")
    assert tags["func_name"] == qualname(add_note)
