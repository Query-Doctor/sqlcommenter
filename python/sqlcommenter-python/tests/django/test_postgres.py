"""End to end: the comment reaches Postgres and Query Doctor reads the call site from it."""
import asyncio
import inspect
import os
import sys
import uuid
from concurrent.futures import ThreadPoolExecutor

import django
import pytest
from asgiref.sync import async_to_sync, sync_to_async
from django.db import connection, connections
from django.test import TestCase, TransactionTestCase

from .. import pg
from . import views
from .models import Author, Book

HERE = os.path.abspath(__file__)
VIEWS = os.path.abspath(views.__file__)

pytestmark = pg.needs_pg


def line_of(function, text):
    """The line of `function`'s source that contains `text`."""
    lines, first = inspect.getsourcelines(function)
    return first + next(i for i, line in enumerate(lines) if text in line)


class PostgresTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        author = Author.objects.create(name="Ursula")
        Book.objects.create(title="50% off", author=author)

    def setUp(self):
        pg.reset()

    def test_the_backend_runs_on_the_driver_this_job_installed(self):
        # Django picks psycopg 3 whenever it is importable; CI installs one driver per job.
        expected = os.environ.get("SQLCOMMENTER_DJANGO_DRIVER")
        if not expected:
            pytest.skip("SQLCOMMENTER_DJANGO_DRIVER is not set")
        assert connection.Database.__name__ == expected

    def test_a_lazy_foreign_key_load_names_the_line_that_touched_it(self):
        query_line = sys._getframe().f_lineno + 1
        book = Book.objects.get(title="50% off")
        load_line = sys._getframe().f_lineno + 1
        assert book.author.name == "Ursula"

        select_tags = pg.read_tags(pg.recorded('%FROM "django_book"%'))
        assert pg.call_site(select_tags["file"]) == (HERE, query_line)
        load_tags = pg.read_tags(pg.recorded('%FROM "django_author"%'))
        assert pg.call_site(load_tags["file"]) == (HERE, load_line)
        assert load_tags["framework"] == f"django:{django.get_version()}"
        assert "controller" not in load_tags
        if sys.version_info >= (3, 11):
            # The column of `book.author`, counted from 1 like the Node packages.
            line_text = open(HERE).read().splitlines()[load_line - 1]
            assert load_tags["file"].endswith(f":{line_text.index('book.author') + 1}")
            assert load_tags["func_name"] == (
                "PostgresTests.test_a_lazy_foreign_key_load_names_the_line_that_touched_it"
            )

    def test_an_n_plus_one_in_a_view_names_the_view_line_with_its_route(self):
        response = self.client.get("/books/")
        assert response.content == b"50% off by Ursula"
        line = line_of(views.book_titles, "book.author.name")
        for table in ("django_book", "django_author"):
            tags = pg.read_tags(pg.recorded(f'%FROM "{table}"%'))
            assert pg.call_site(tags["file"]) == (VIEWS, line)
            assert tags["controller"] == "book-titles"
            assert tags["route"] == "/books/"
            assert tags["method"] == "GET"
            # Before 3.12 the author load runs in the comprehension's own frame, which
            # is named after the view from 3.11 and has no name to give before.
            named = sys.version_info >= (3, 11) or table == "django_book"
            assert tags.get("func_name") == ("book_titles" if named else None)

    def test_raw_sql_through_the_orm_keeps_a_single_percent(self):
        marker = f"m_{uuid.uuid4().hex}"
        query = f"SELECT id, name, '50%%' AS {marker} FROM django_author WHERE name = %s"
        line = sys._getframe().f_lineno + 1
        authors = list(Author.objects.raw(query, ["Ursula"]))
        assert getattr(authors[0], marker) == "50%"
        stored = pg.recorded(f"%{marker}%")
        # A doubled %% left in the stored text would break URL decoding.
        assert "%%" not in stored
        assert pg.call_site(pg.read_tags(stored)["file"]) == (HERE, line)

    def test_a_cursor_statement_without_parameters_keeps_a_single_percent(self):
        marker = f"m_{uuid.uuid4().hex}"
        with connection.cursor() as cursor:
            line = sys._getframe().f_lineno + 1
            cursor.execute(f"SELECT '50%' AS {marker}")
            assert cursor.fetchone() == ("50%",)
        stored = pg.recorded(f"%{marker}%")
        assert "%%" not in stored
        assert pg.call_site(pg.read_tags(stored)["file"]) == (HERE, line)


async def count_authors():
    return await Author.objects.filter(name="Ursula").acount()


async def count_books():
    return await Book.objects.filter(title="50% off").acount()


async def count_both():
    return await asyncio.gather(count_authors(), count_books())


class AsyncPostgresTests(TestCase):
    """Django's async ORM runs each query through sync_to_async on another thread."""

    @classmethod
    def setUpTestData(cls):
        Book.objects.create(title="50% off", author=Author.objects.create(name="Ursula"))

    def setUp(self):
        pg.reset()

    def assert_each_names_its_own_line(self):
        for table, function in (("django_author", count_authors), ("django_book", count_books)):
            tags = pg.read_tags(pg.recorded(f'SELECT COUNT(*)%FROM "{table}"%'))
            assert pg.call_site(tags["file"]) == (HERE, function.__code__.co_firstlineno + 1)
            if sys.version_info >= (3, 11):
                assert tags["func_name"] == function.__name__

    def test_concurrent_awaits_each_name_their_own_line(self):
        assert async_to_sync(count_both)() == [1, 1]
        self.assert_each_names_its_own_line()

    def test_an_async_view_names_its_line_with_its_route(self):
        response = async_to_sync(self.async_client.get)("/books/count/")
        assert response.content == b"1"
        tags = pg.read_tags(pg.recorded('SELECT COUNT(*)%FROM "django_book"%'))
        assert pg.call_site(tags["file"]) == (VIEWS, line_of(views.book_count, "acount()"))
        assert (tags["controller"], tags["route"]) == ("book-count", "/books/count/")


class AsyncServerTests(TransactionTestCase):
    """As under an ASGI server: an event loop on its own thread, with no AsyncToSync above it."""

    databases = "__all__"

    def setUp(self):
        Book.objects.create(title="50% off", author=Author.objects.create(name="Ursula"))
        pg.reset()

    def test_concurrent_awaits_each_name_their_own_line(self):
        async def serve():
            try:
                return await count_both()
            finally:
                # The connection lives on sync_to_async's thread; close it there.
                await sync_to_async(connections.close_all)()

        with ThreadPoolExecutor(max_workers=1) as executor:
            assert executor.submit(asyncio.run, serve()).result() == [1, 1]
        AsyncPostgresTests.assert_each_names_its_own_line(self)

    def test_async_for_over_a_queryset_names_the_loop_line(self):
        # `async for` awaits the queryset's async generator through an
        # async_generator_asend object, which exposes no frame of its own.
        with ThreadPoolExecutor(max_workers=1) as executor:
            assert executor.submit(asyncio.run, titles()).result() == ["50% off"]
        tags = pg.tags_of('%FROM "django_book"%')
        # Before 3.12 the loop runs in the comprehension's own frame, which has no name before 3.11.
        pg.assert_site(
            tags, HERE, pg.line_of(titles, "async for"), at="[book.title", func_name="titles",
            func_name_before_3_11=None,
        )
        assert tags["framework"] == f"django:{django.get_version()}"

    def test_anext_over_a_queryset_names_its_line(self):
        with ThreadPoolExecutor(max_workers=1) as executor:
            assert executor.submit(asyncio.run, first_title()).result() == "50% off"
        pg.assert_site(
            pg.tags_of('%FROM "django_book"%'), HERE, pg.line_of(first_title, "anext("), at="await anext(",
            func_name="first_title",
        )


async def first_title():
    try:
        book = await anext(aiter(Book.objects.all()), None)
        return book.title
    finally:
        await sync_to_async(connections.close_all)()


async def titles():
    try:
        return [book.title async for book in Book.objects.all()]
    finally:
        await sync_to_async(connections.close_all)()


def count_on_a_thread_the_app_starts():
    def count():
        try:
            return Author.objects.filter(name="Ursula").count()
        finally:
            connections.close_all()

    with ThreadPoolExecutor(max_workers=1) as executor:
        return executor.submit(count).result()


class ThreadTests(TransactionTestCase):
    def setUp(self):
        Author.objects.create(name="Ursula")
        pg.reset()

    def test_a_query_on_a_thread_the_app_started_names_the_line_on_that_thread(self):
        assert count_on_a_thread_the_app_starts() == 1
        pg.assert_site(
            pg.tags_of('SELECT COUNT(*)%FROM "django_author"%'), HERE,
            pg.line_of(count_on_a_thread_the_app_starts, "Author.objects"), at="Author.objects",
            func_name="count_on_a_thread_the_app_starts.<locals>.count",
        )
