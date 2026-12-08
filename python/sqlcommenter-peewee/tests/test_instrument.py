import asyncio
import os
import sys

import peewee
import pytest

from query_doctor_sqlcommenter_peewee import instrument

HERE = os.path.abspath(__file__)


class RecordingPostgres(peewee.PostgresqlDatabase):
    """Records what reaches execute_sql instead of sending it."""

    def __init__(self):
        super().__init__("unused")
        self.sent = []

    def execute_sql(self, sql, params=None, *args, **kwargs):
        self.sent.append((sql, params, args, kwargs))


def test_the_statement_carries_the_call_site_with_percent_doubled_for_psycopg():
    db = instrument(RecordingPostgres())
    line = sys._getframe().f_lineno + 1
    db.execute_sql("SELECT %s", (1,))
    sql, params, _, _ = db.sent[0]
    assert params == (1,)
    # psycopg2 and psycopg 3 format `%` even when Peewee passes them an empty tuple.
    encoded_here = HERE.replace("/", "%%2F")
    assert sql.startswith(f"SELECT %s/*db_driver='peewee',file='{encoded_here}%%3A{line}")


def test_percent_is_doubled_without_parameters_too():
    # Peewee sends `params or ()`, and both psycopg drivers format against ().
    db = instrument(RecordingPostgres())
    db.execute_sql("SELECT 1")
    sql = db.sent[0][0]
    assert "%%2F" in sql and "%2F" not in sql.replace("%%2F", "")


def test_extra_arguments_reach_peewee_unchanged():
    # PostgresqlExtDatabase takes named_cursor; Peewee 3 takes commit.
    db = instrument(RecordingPostgres())
    db.execute_sql("SELECT 1", None, named_cursor=True)
    assert db.sent[0][1:] == (None, (), {"named_cursor": True})


def test_a_statement_that_is_not_a_string_is_sent_unchanged():
    statement = b"SELECT 1"
    db = instrument(RecordingPostgres())
    db.execute_sql(statement)
    assert db.sent[0][0] is statement


def test_instrumenting_twice_tags_once():
    db = instrument(instrument(RecordingPostgres()))
    db.execute_sql("SELECT 1")
    assert db.sent[0][0].count("/*") == 1


def test_a_statement_that_already_ends_in_a_comment_is_sent_unchanged():
    db = instrument(RecordingPostgres())
    db.execute_sql("SELECT 1 /*app='mine'*/;")
    assert db.sent[0][0] == "SELECT 1 /*app='mine'*/;"


def test_a_database_proxy_instruments_what_it_is_initialized_with():
    proxy = peewee.DatabaseProxy()
    assert instrument(proxy) is proxy
    db = RecordingPostgres()
    proxy.initialize(db)
    proxy.execute_sql("SELECT 1")
    assert "/*db_driver='peewee'" in db.sent[0][0]


def test_a_proxy_already_initialized_is_instrumented_now():
    db = RecordingPostgres()
    proxy = peewee.DatabaseProxy()
    proxy.initialize(db)
    instrument(proxy)
    db.execute_sql("SELECT 1")
    assert "/*db_driver='peewee'" in db.sent[0][0]


def test_a_database_that_is_not_postgres_is_refused():
    with pytest.raises(TypeError, match="Postgres"):
        instrument(peewee.SqliteDatabase(":memory:"))


def test_asyncpg_gets_percent_doubled_only_when_there_are_parameters():
    # playhouse.pwasyncio rewrites %% to % for asyncpg only when params are non-empty.
    pwasyncio = pytest.importorskip("playhouse.pwasyncio")

    class RecordingAsyncPostgres(pwasyncio.AsyncPostgresqlDatabase):
        def __init__(self):
            super().__init__("unused")
            self.sent = []

        def execute_sql(self, sql, params=None, *args, **kwargs):
            self.sent.append(sql)

        async def aexecute_sql(self, sql, params=None):
            self.sent.append(sql)

    # Built inside the loop: on Python 3.9 its asyncio.Lock binds to the current loop.
    async def main():
        db = instrument(RecordingAsyncPostgres())
        db.execute_sql("SELECT 1")
        db.execute_sql("SELECT %s", (1,))
        await db.aexecute_sql("SELECT %s", (1,))
        return db.sent

    line = main.__code__.co_firstlineno + 4
    without, with_params, direct = asyncio.run(main())
    assert "%2F" in without and "%%" not in without
    assert "%%2F" in with_params
    assert f"{HERE.replace('/', '%%2F')}%%3A{line}" in direct
