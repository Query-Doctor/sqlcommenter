"""Statements sent inside Peewee transactions and savepoints name the app line that sent them.

Peewee sends each write when the app calls it (`save`, `create`, `execute`); nothing is buffered
until commit, so every statement below is pinned to the line that issued it.

Needs SQLCOMMENTER_PG as in test_postgres.py.
"""
import asyncio
import os
import uuid

import peewee
import pytest

from query_doctor_sqlcommenter_peewee import instrument

from .test_postgres import (  # noqa: F401
    DRIVERS,
    PEEWEE_4,
    PG,
    connect_params,
    database,
    fresh_pg_stat_statements,
    qualname,
    site,
    stored_tags,
)

pytestmark = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")
HERE = os.path.abspath(__file__)


@pytest.fixture(params=DRIVERS)
def notes(request):
    """A `Note` model on a fresh table, bound to a database on the requested driver."""
    db = database(request.param)

    class Note(peewee.Model):
        body = peewee.TextField()

        class Meta:
            database = db
            table_name = f"note_{uuid.uuid4().hex[:12]}"

    db.create_tables([Note])
    yield db, Note
    db.drop_tables([Note])
    db.close()


def inserted(Note):
    return stored_tags(f'INSERT INTO "{Note._meta.table_name}"%')


def test_a_query_in_an_atomic_block_names_its_line(notes):
    db, Note = notes
    with db.atomic():
        Note.create(body="a")  # site: atomic-block
    tags = inserted(Note)
    assert tags["file"] == site(HERE, "atomic-block", "Note.create")
    assert tags["func_name"] == qualname(test_a_query_in_an_atomic_block_names_its_line)


def test_a_query_in_an_atomic_decorated_function_names_its_line(notes):
    db, Note = notes

    @db.atomic()
    def add_note():
        Note.create(body="a")  # site: atomic-decorator

    add_note()
    tags = inserted(Note)
    assert tags["file"] == site(HERE, "atomic-decorator", "Note.create")
    assert tags["func_name"] == qualname(add_note)


def test_a_query_between_begin_and_commit_names_its_line(notes):
    db, Note = notes
    with db.manual_commit():
        db.begin()
        Note.create(body="a")  # site: begin-commit
        db.commit()
    tags = inserted(Note)
    assert tags["file"] == site(HERE, "begin-commit", "Note.create")
    assert tags["func_name"] == qualname(test_a_query_between_begin_and_commit_names_its_line)


def test_a_query_in_a_transaction_committed_midway_names_its_line(notes):
    db, Note = notes
    with db.transaction() as txn:
        Note.create(body="a")
        txn.commit()
        Note.update(body="b").execute()  # site: after-commit
    tags = stored_tags(f'UPDATE "{Note._meta.table_name}"%')
    assert tags["file"] == site(HERE, "after-commit", "Note.update")
    assert tags["func_name"] == qualname(test_a_query_in_a_transaction_committed_midway_names_its_line)


def test_a_query_in_a_nested_atomic_block_names_its_line(notes):
    # The inner atomic() is a savepoint.
    db, Note = notes
    with db.atomic():
        with db.atomic():
            Note.create(body="a")  # site: nested-atomic
    tags = inserted(Note)
    assert tags["file"] == site(HERE, "nested-atomic", "Note.create")
    assert tags["func_name"] == qualname(test_a_query_in_a_nested_atomic_block_names_its_line)


def test_queries_around_a_rolled_back_savepoint_name_their_lines(notes):
    db, Note = notes
    with db.atomic():
        with db.savepoint() as savepoint:
            Note.delete().execute()  # site: in-savepoint
            savepoint.rollback()
        Note.update(body="b").execute()  # site: after-savepoint
    inside = stored_tags(f'DELETE FROM "{Note._meta.table_name}"%')
    after = stored_tags(f'UPDATE "{Note._meta.table_name}"%')
    assert inside["file"] == site(HERE, "in-savepoint", "Note.delete")
    assert after["file"] == site(HERE, "after-savepoint", "Note.update")
    expected = qualname(test_queries_around_a_rolled_back_savepoint_name_their_lines)
    assert inside["func_name"] == after["func_name"] == expected


@pytest.mark.skipif(not PEEWEE_4, reason="playhouse.pwasyncio arrived in Peewee 4")
def test_an_async_atomic_block_names_the_awaiting_line():
    pytest.importorskip("asyncpg")
    from playhouse.pwasyncio import AsyncPostgresqlDatabase

    name, params = connect_params()

    class Note(peewee.Model):
        body = peewee.TextField()

        class Meta:
            table_name = f"note_{uuid.uuid4().hex[:12]}"

    async def add_note(db):
        async with db.atomic():
            async with db.atomic():
                await db.run(Note.create, body="a")  # site: async-atomic

    async def main():
        # Built inside the loop: on Python 3.9 its asyncio.Lock binds to the current loop.
        db = instrument(AsyncPostgresqlDatabase(name, **params))
        Note.bind(db)
        async with db:
            await db.acreate_tables([Note])
            try:
                await add_note(db)
            finally:
                await db.adrop_tables([Note])
        await db.close_pool()

    asyncio.run(main())
    tags = inserted(Note)
    assert tags["file"] == site(HERE, "async-atomic", "await db.run")
    assert tags["func_name"] == qualname(add_note)
