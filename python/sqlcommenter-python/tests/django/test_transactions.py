"""End to end: statements inside Django's transactions name the app line that sent them.

TransactionTestCase, so each atomic block is a real transaction rather than a savepoint
inside the one TestCase wraps every test in.
"""
import os

from django.db import transaction
from django.test import TransactionTestCase

from .. import pg
from .models import Author, Book

HERE = os.path.abspath(__file__)

pytestmark = pg.needs_pg


@transaction.atomic
def place_order(title):
    author = Author.objects.create(name="Ursula")
    return Book.objects.create(title=title, author=author)


def rename_in_a_block():
    with transaction.atomic():
        Author.objects.filter(name="Ursula").update(name="Ursula K.")


def rename_with_begin_and_commit():
    transaction.set_autocommit(False)
    try:
        Author.objects.filter(name="Ursula").update(name="Ursula K.")
        transaction.commit()
    finally:
        transaction.set_autocommit(True)


def add_a_book_in_a_savepoint():
    with transaction.atomic():
        author = Author.objects.create(name="Ursula")
        with transaction.atomic():
            Book.objects.create(title="50% off", author=author)


def fail_a_savepoint():
    with transaction.atomic():
        Author.objects.create(name="Ursula")
        try:
            with transaction.atomic():
                Author.objects.create(name="Le Guin")
                raise ValueError("roll the savepoint back")
        except ValueError:
            pass


def rename_on_commit():
    with transaction.atomic():
        Author.objects.create(name="Ursula")
        transaction.on_commit(lambda: Author.objects.filter(name="Ursula").update(name="Ursula K."))


class TransactionTests(TransactionTestCase):
    def setUp(self):
        pg.reset()

    def test_the_decorator_form_names_each_line_in_the_function(self):
        place_order("50% off")
        pg.assert_site(
            pg.tags_of('INSERT INTO "django_author"%'), HERE, pg.line_of(place_order, "Author.objects"),
            at="Author.objects", func_name="place_order",
        )
        pg.assert_site(
            pg.tags_of('INSERT INTO "django_book"%'), HERE, pg.line_of(place_order, "Book.objects"),
            at="Book.objects", func_name="place_order",
        )

    def test_the_block_form_names_the_line_in_the_block(self):
        Author.objects.create(name="Ursula")
        pg.reset()
        rename_in_a_block()
        pg.assert_site(
            pg.tags_of('UPDATE "django_author"%'), HERE, pg.line_of(rename_in_a_block, ".update("),
            at="Author.objects", func_name="rename_in_a_block",
        )

    def test_set_autocommit_and_commit_name_the_line_between_them(self):
        Author.objects.create(name="Ursula")
        pg.reset()
        rename_with_begin_and_commit()
        pg.assert_site(
            pg.tags_of('UPDATE "django_author"%'), HERE, pg.line_of(rename_with_begin_and_commit, ".update("),
            at="Author.objects", func_name="rename_with_begin_and_commit",
        )
        assert Author.objects.get().name == "Ursula K."

    def test_a_nested_block_names_its_own_lines_and_its_savepoint_the_inner_with(self):
        add_a_book_in_a_savepoint()
        inner_with = pg.line_of(add_a_book_in_a_savepoint, "        with transaction.atomic()")
        pg.assert_site(
            pg.tags_of('INSERT INTO "django_book"%'), HERE, pg.line_of(add_a_book_in_a_savepoint, "Book.objects"),
            at="Book.objects", func_name="add_a_book_in_a_savepoint",
        )
        # Django sends SAVEPOINT and RELEASE through the cursor when the block opens and closes.
        for statement in ("SAVEPOINT %", "RELEASE SAVEPOINT %"):
            pg.assert_site(
                pg.tags_of(statement), HERE, inner_with, at="transaction.atomic()",
                func_name="add_a_book_in_a_savepoint",
            )

    def test_a_savepoint_rolled_back_names_the_inner_with(self):
        fail_a_savepoint()
        assert list(Author.objects.values_list("name", flat=True)) == ["Ursula"]
        inner_with = pg.line_of(fail_a_savepoint, "        with transaction.atomic()")
        pg.assert_site(
            pg.tags_of("ROLLBACK TO SAVEPOINT %"), HERE, inner_with, at="transaction.atomic()",
            func_name="fail_a_savepoint",
        )

    def test_a_write_on_commit_names_the_callback_line_after_its_holder(self):
        rename_on_commit()
        assert Author.objects.get().name == "Ursula K."
        pg.assert_site(
            pg.tags_of('UPDATE "django_author"%'), HERE, pg.line_of(rename_on_commit, "transaction.on_commit"),
            at="Author.objects", func_name="rename_on_commit", func_name_before_3_11=None,
        )
