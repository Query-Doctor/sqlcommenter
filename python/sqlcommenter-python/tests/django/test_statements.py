"""End to end: statement text, prepared statements and pooled connections keep each call site's tags."""
import os
import sys
import uuid
from contextlib import contextmanager
from importlib.util import find_spec

import pytest
from django.db import connection, connections
from django.test import TransactionTestCase

from .. import pg
from . import views
from .spy import sent
from .models import Author

HERE = os.path.abspath(__file__)
VIEWS = os.path.abspath(views.__file__)

pytestmark = pg.needs_pg

# Django prepares statements and pools connections only on psycopg 3, which it picks whenever it is installed.
needs_psycopg = pytest.mark.skipif(
    find_spec("psycopg") is None, reason="Django prepares statements and pools connections only on psycopg 3"
)


@contextmanager
def extra_connection(alias, **options):
    """A connection under `alias` to the default test database, with `options`, on this thread only."""
    default = connections["default"]
    wrapper = type(default)({**default.settings_dict, "OPTIONS": options}, alias)
    connections[alias] = wrapper
    try:
        yield wrapper
    finally:
        wrapper.close()
        if options.get("pool"):
            wrapper.close_pool()
        del connections[alias]


def count_from_the_first_site(using="default"):
    return Author.objects.using(using).filter(name="Ursula").count()


def count_from_the_second_site(using="default"):
    return Author.objects.using(using).filter(name="Ursula").count()


def backend_pid(using):
    connections[using].ensure_connection()
    return connections[using].connection.info.backend_pid


class StatementTests(TransactionTestCase):
    def setUp(self):
        Author.objects.create(name="Ursula")
        pg.reset()

    def assert_counted_from(self, tags, function):
        pg.assert_site(
            tags, HERE, pg.line_of(function, "Author.objects"), at="Author.objects", func_name=function.__name__,
        )

    def test_the_same_sql_from_two_call_sites_is_sent_with_each_ones_line(self):
        with sent() as texts:
            count_from_the_first_site()
            count_from_the_second_site()
        assert len(texts) == 2
        self.assert_counted_from(pg.read_tags(texts[0]), count_from_the_first_site)
        self.assert_counted_from(pg.read_tags(texts[1]), count_from_the_second_site)
        # pg_stat_statements keeps the first text it sees per statement (SPEC.md 3), so the
        # second call site is counted under the first one's tags.
        self.assert_counted_from(pg.tags_of('SELECT COUNT(*)%FROM "django_author"%'), count_from_the_first_site)

    @needs_psycopg
    def test_prepared_statements_are_kept_apart_per_call_site(self):
        with extra_connection("prepared", server_side_binding=True, prepare_threshold=0):
            for _ in range(2):
                count_from_the_first_site("prepared")
                count_from_the_second_site("prepared")
            prepared = self.prepared_counts("prepared")
        # psycopg keys its prepared statements by the text it sends, comment included.
        assert len(prepared) == 2, prepared
        self.assert_counted_from(pg.read_tags(prepared[0]), count_from_the_first_site)
        self.assert_counted_from(pg.read_tags(prepared[1]), count_from_the_second_site)

    @needs_psycopg
    def test_prepared_statements_are_kept_apart_per_route(self):
        with extra_connection("prepared", server_side_binding=True, prepare_threshold=0):
            for _ in range(2):
                for path in ("/prepared/a/", "/prepared/b/"):
                    assert self.client.get(path).status_code == 200
            prepared = self.prepared_counts("prepared", table="django_author", statement="SELECT")
        assert [(tags["route"], tags["controller"]) for tags in map(pg.read_tags, prepared)] == [
            ("/prepared/a/", "prepared-a"),
            ("/prepared/b/", "prepared-b"),
        ]
        for tags in map(pg.read_tags, prepared):
            pg.assert_site(
                tags, VIEWS, pg.line_of(views.home_prepared, "Author.objects"), at="list(",
                func_name="home_prepared",
            )

    @staticmethod
    def prepared_counts(using, table="django_author", statement="SELECT COUNT(*)"):
        with connections[using].cursor() as cursor:
            cursor.execute(
                "SELECT statement FROM pg_prepared_statements WHERE statement LIKE %s ORDER BY prepare_time",
                [f'{statement}%FROM "{table}"%'],
            )
            return [row[0] for row in cursor.fetchall()]

    @needs_psycopg
    def test_a_pooled_connection_reused_by_two_call_sites_tags_each_with_its_own_line(self):
        pytest.importorskip("psycopg_pool")
        # One connection in the pool, so the second checkout gets the one the first returned.
        stored = 'SELECT COUNT(*)%FROM "django_author"%'
        with extra_connection("pooled", pool={"min_size": 1, "max_size": 1}) as pooled:
            first_pid = backend_pid("pooled")
            count_from_the_first_site("pooled")
            self.assert_counted_from(pg.tags_of(stored), count_from_the_first_site)
            pooled.close()  # back to the pool
            # pg_stat_statements would keep the first site's text for the second one's query.
            pg.reset()
            second_pid = backend_pid("pooled")
            count_from_the_second_site("pooled")
            self.assert_counted_from(pg.tags_of(stored), count_from_the_second_site)
        assert first_pid == second_pid


class PlacementTests(TransactionTestCase):
    def setUp(self):
        pg.reset()

    def test_the_comment_goes_before_a_trailing_semicolon(self):
        marker = f"m_{uuid.uuid4().hex}"
        with connection.cursor() as cursor:
            line = sys._getframe().f_lineno + 1
            cursor.execute(f"SELECT 1 AS {marker};")
        stored = pg.recorded(f"%{marker}%")
        # With the comment after the `;`, Postgres would store the statement without it.
        assert stored.startswith(f"SELECT $1 AS {marker}/*")
        pg.assert_site(
            pg.read_tags(stored), HERE, line, at="cursor.execute",
            func_name="PlacementTests.test_the_comment_goes_before_a_trailing_semicolon",
        )

    def test_a_statement_that_already_ends_in_a_comment_is_sent_unchanged(self):
        marker = f"m_{uuid.uuid4().hex}"
        with sent() as texts, connection.cursor() as cursor:
            cursor.execute(f"SELECT 1 AS {marker} /*app='mine'*/;")
        assert texts == [f"SELECT 1 AS {marker} /*app='mine'*/;"]
        assert pg.tags_of(f"%{marker}%") == {"app": "mine"}
