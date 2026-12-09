"""End to end: the request keys reach Postgres with the request that sent the statement, and only with it."""
import asyncio
import os
from concurrent.futures import ThreadPoolExecutor

from asgiref.sync import async_to_sync
from django.db import connections
from django.test import AsyncClient, Client, TransactionTestCase, override_settings

from .. import pg
from . import views
from .spy import sent
from .models import Author

HERE = os.path.abspath(__file__)
VIEWS = os.path.abspath(views.__file__)

pytestmark = pg.needs_pg


def tags_by_route(texts, start):
    return {tags["route"]: tags for tags in (pg.read_tags(text) for text in texts if text.startswith(start))}


def count_outside_a_request():
    return Author.objects.filter(name="Ursula").count()


class RequestTests(TransactionTestCase):
    def setUp(self):
        Author.objects.create(name="Ursula")
        pg.reset()

    def test_two_routes_through_one_call_site_each_carry_their_own_route(self):
        for route, controller in (("/", "home"), ("/path/", "some-path")):
            # pg_stat_statements keeps one text for both routes' statements, so one route at a time.
            pg.reset()
            assert self.client.get(route).status_code == 200
            tags = pg.tags_of('SELECT "django_author"%')
            assert (tags["route"], tags["controller"], tags["method"]) == (route, controller, "GET")
            pg.assert_site(tags, VIEWS, pg.line_of(views.home, "Author.objects"), at="list(", func_name="home")

    def test_a_query_outside_a_request_and_after_one_carries_no_request_keys(self):
        assert self.client.get("/path/").status_code == 200
        pg.reset()
        count_outside_a_request()
        tags = pg.tags_of('SELECT COUNT(*)%FROM "django_author"%')
        assert not {"route", "method", "controller"} & set(tags), tags
        pg.assert_site(
            tags, HERE, pg.line_of(count_outside_a_request, "Author.objects"), at="Author.objects",
            func_name="count_outside_a_request",
        )

    def assert_each_route_kept_its_own_tags(self, texts, routes, path, line, at, func_name):
        by_route = tags_by_route(texts, "SELECT COUNT(*)")
        assert sorted(by_route) == sorted(route for route, _ in routes)
        for route, controller in routes:
            tags = by_route[route]
            assert (tags["controller"], tags["method"]) == (controller, "GET")
            pg.assert_site(tags, path, line, at=at, func_name=func_name)

    def test_concurrent_requests_on_two_threads_keep_their_own_route(self):
        # Both requests wait for each other inside their views, so both are in flight at once.
        views.meeting = views.Meeting(2)

        def get(path):
            try:
                return Client().get(path).status_code
            finally:
                connections.close_all()

        with sent() as texts, ThreadPoolExecutor(max_workers=2) as executor:
            assert list(executor.map(get, ["/meet/a/", "/meet/b/"])) == [200, 200]
        # The view calls a helper, whose line is the first app frame.
        self.assert_each_route_kept_its_own_tags(
            texts,
            [("/meet/a/", "meet-a"), ("/meet/b/", "meet-b")],
            VIEWS, pg.line_of(views.count_ursulas, "Author.objects"), at="Author.objects", func_name="count_ursulas",
        )

    def test_concurrent_async_requests_keep_their_own_route(self):
        views.meeting = views.Meeting(2)

        async def both():
            client = AsyncClient()
            return await asyncio.gather(client.get("/ameet/a/"), client.get("/ameet/b/"))

        with sent() as texts:
            assert [response.status_code for response in async_to_sync(both)()] == [200, 200]
        self.assert_each_route_kept_its_own_tags(
            texts,
            [("/ameet/a/", "ameet-a"), ("/ameet/b/", "ameet-b")],
            VIEWS, pg.line_of(views.ameet_then_count, "acount()"), at="await", func_name="ameet_then_count",
        )


@override_settings(
    ROOT_URLCONF="tests.django.session_urls",
    MIDDLEWARE=["query_doctor_sqlcommenter.django.middleware.SqlCommenter", "tests.django.session_urls.SessionLookup"],
)
class RoutingTests(TransactionTestCase):
    def get(self, url):
        """The status, and the tags of the middleware's and the view's queries, as the driver received them."""
        with sent() as texts:
            # A new client, so it loads the overridden middleware.
            status = Client().get(url).status_code
        by_label = {}
        for text in texts:
            for label in ("session_lookup", "in_view"):
                if f" AS {label}" in text:
                    by_label[label] = (text, pg.read_tags(text))
        assert sorted(by_label) == ["in_view", "session_lookup"], texts
        return status, by_label

    def test_a_middleware_query_before_url_resolution_carries_the_method_and_no_route(self):
        status, by_label = self.get("/api/v2/things/5/")
        assert status == 200
        _, tags = by_label["session_lookup"]
        assert tags["method"] == "GET"
        assert not {"route", "controller"} & set(tags), tags

    def test_a_route_through_an_include_carries_its_prefix_and_namespace(self):
        status, by_label = self.get("/api/v2/things/5/")
        assert status == 200
        _, tags = by_label["in_view"]
        assert (tags["route"], tags["controller"], tags["method"]) == (
            "/api/<str:version>/things/<int:pk>/", "v:thing", "GET",
        )

    def test_an_unmatched_request_sends_no_route_and_nothing_of_its_url(self):
        status, by_label = self.get("/reset-password/abc123?token=s3cret")
        assert status == 404
        for text, tags in by_label.values():
            assert "abc123" not in text and "s3cret" not in text and "reset" not in text, text
            assert tags["method"] == "GET"
            assert not {"route", "controller"} & set(tags), tags
