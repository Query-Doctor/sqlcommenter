"""End to end: a Flask view's query reaches Postgres with its route and the view's line."""
import os
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from importlib.metadata import version

import pytest
from flask import Blueprint, Flask, copy_current_request_context, request
from werkzeug.middleware.dispatcher import DispatcherMiddleware
from werkzeug.test import Client

from .. import cursors, pg
from ..cursors import commenter_connection

pytestmark = pg.needs_pg
by_driver = pytest.mark.parametrize("driver", cursors.DRIVERS)
HERE = os.path.abspath(__file__)
MARKER = f"m_{uuid.uuid4().hex}"

app = Flask(__name__)
meeting = None


def select(conn, *args):
    cur = conn.cursor()
    cur.execute(f"SELECT %s AS {MARKER}, '50%%' AS discount", args or (1,))
    return cur.fetchone()[0]


@app.route("/orders/<int:order_id>")
def show_order(order_id):
    conn = commenter_connection(request.args["driver"])
    try:
        cur = conn.cursor()
        cur.execute(f"SELECT %s AS {MARKER}, '50%%' AS discount", (order_id,))
        return {"id": cur.fetchone()[0]}
    finally:
        conn.close()


@app.route("/carts/<int:cart_id>")
@app.route("/wishlists/<int:cart_id>")
def show_list(cart_id):
    if meeting is not None:
        meeting.wait()
    conn = commenter_connection(request.args["driver"])
    try:
        return {"id": select(conn, cart_id)}
    finally:
        conn.close()


@app.route("/receipts/<int:receipt_id>")
def send_receipt(receipt_id):
    @copy_current_request_context
    def in_the_background():
        conn = commenter_connection(request.args["driver"])
        try:
            return select(conn, receipt_id)
        finally:
            conn.close()

    with ThreadPoolExecutor(max_workers=1) as executor:
        return {"id": executor.submit(in_the_background).result()}


def by_route():
    """The tags each route sent, read from the driver: one pg_stat_statements entry holds them all."""
    tags = [pg.read_tags(text) for text in cursors.sent if MARKER in text]
    routes = {t.get("route") for t in tags}
    assert len(routes) == len(tags), tags
    return {t.get("route"): t for t in tags}


def assert_selected(tags):
    pg.assert_site(tags, HERE, pg.line_of(select, "cur.execute"), at="cur.execute", func_name="select")


@pytest.fixture(autouse=True)
def fresh():
    global meeting
    pg.reset()
    cursors.sent.clear()
    meeting = None


@by_driver
def test_a_query_in_a_view_carries_the_route_and_the_view_line(driver):
    assert app.test_client().get(f"/orders/7?driver={driver}").json == {"id": 7}
    stored = pg.recorded(f"%{MARKER}%")
    assert "%%" not in stored
    tags = pg.read_tags(stored)
    assert tags["framework"] == f"flask:{version('flask')}"
    assert (tags["controller"], tags["route"], tags["method"]) == ("show_order", "/orders/<int:order_id>", "GET")
    pg.assert_site(tags, HERE, pg.line_of(show_order, "cur.execute"), at="cur.execute", func_name="show_order")


@by_driver
def test_two_routes_through_one_call_site_each_carry_their_own_route(driver):
    client = app.test_client()
    for path, route in (("/carts/1", "/carts/<int:cart_id>"), ("/wishlists/2", "/wishlists/<int:cart_id>")):
        # pg_stat_statements keeps one text for both routes' statements, so one route at a time.
        pg.reset()
        assert client.get(f"{path}?driver={driver}").status_code == 200
        tags = pg.tags_of(f"%{MARKER}%")
        assert (tags["route"], tags["controller"], tags["method"]) == (route, "show_list", "GET")
        assert_selected(tags)


@by_driver
def test_a_query_outside_a_request_and_after_one_carries_no_request_keys(driver):
    assert app.test_client().get(f"/carts/1?driver={driver}").status_code == 200
    cursors.sent.clear()
    conn = commenter_connection(driver)
    try:
        select(conn)
    finally:
        conn.close()
    [tags] = by_route().values()
    assert not {"framework", "controller", "route", "method"} & set(tags), tags
    assert_selected(tags)


@by_driver
def test_concurrent_requests_keep_their_own_route(driver):
    global meeting
    # Both requests wait for each other inside the view, so both are in flight at once.
    meeting = threading.Barrier(2, timeout=10)
    with ThreadPoolExecutor(max_workers=2) as executor:
        paths = [f"/carts/1?driver={driver}", f"/wishlists/2?driver={driver}"]
        responses = executor.map(lambda path: app.test_client().get(path), paths)
        assert [r.json for r in responses] == [{"id": 1}, {"id": 2}]
    sent = by_route()
    assert sorted(sent) == ["/carts/<int:cart_id>", "/wishlists/<int:cart_id>"]
    for tags in sent.values():
        assert_selected(tags)


@by_driver
def test_a_thread_given_the_request_context_carries_the_route_and_its_own_line(driver):
    assert app.test_client().get(f"/receipts/3?driver={driver}").json == {"id": 3}
    [tags] = by_route().values()
    assert (tags["controller"], tags["route"]) == ("send_receipt", "/receipts/<int:receipt_id>")
    assert_selected(tags)


@app.route("/coupons/<int:coupon_id>")
@app.route("/gift-cards/<int:coupon_id>")
def show_coupon(coupon_id):
    cur = shared.cursor()
    cur.execute(f"SELECT %s AS {MARKER}", (coupon_id,), prepare=True)
    return {"id": cur.fetchone()[0]}


shared = None


def test_prepared_statements_are_kept_apart_per_route():
    # psycopg2 never prepares.
    global shared
    pg.importorskip("psycopg")
    shared = commenter_connection("psycopg")
    try:
        client = app.test_client()
        for _ in range(2):
            assert client.get("/coupons/1").json == {"id": 1}
            assert client.get("/gift-cards/2").json == {"id": 2}
        rows = shared.execute(
            "SELECT statement FROM pg_prepared_statements WHERE statement LIKE %s ORDER BY prepare_time",
            (f"%{MARKER}%",),
        ).fetchall()
    finally:
        shared.close()
    # psycopg keys its prepared statements by the text it sends, comment included.
    routes = [pg.read_tags(row[0])["route"] for row in rows]
    assert routes == ["/coupons/<int:coupon_id>", "/gift-cards/<int:coupon_id>"]
    for row in rows:
        pg.assert_site(
            pg.read_tags(row[0]), HERE, pg.line_of(show_coupon, "cur.execute"), at="cur.execute",
            func_name="show_coupon",
        )


# A second app that queries on every request in before_request, as a session
# lookup does, and whose routes come from nested blueprints.
def select_as(suffix):
    conn = commenter_connection(request.headers["x-driver"])
    try:
        cur = conn.cursor()
        cur.execute(f"SELECT 1 AS {MARKER}_{suffix}")
        return cur.fetchone()[0]
    finally:
        conn.close()


things = Blueprint("things", __name__, url_prefix="/things")


@things.route("/<int:thing_id>")
def show_thing(thing_id):
    return {"id": select_as("in_view")}


v1 = Blueprint("v1", __name__, url_prefix="/api/v1")
v1.register_blueprint(things)

site = Flask(__name__)
site.register_blueprint(v1)


@site.before_request
def look_up_session():
    select_as("session_lookup")


@site.errorhandler(404)
def not_found(e):
    select_as("in_view")
    return {}, 404


def sent_as(suffix):
    [text] = [text for text in cursors.sent if f"{MARKER}_{suffix}" in text]
    return text


@by_driver
def test_a_route_from_nested_blueprints_carries_every_prefix(driver):
    assert site.test_client().get("/api/v1/things/3", headers={"x-driver": driver}).json == {"id": 1}
    tags = pg.read_tags(sent_as("in_view"))
    assert (tags["route"], tags["controller"], tags["method"]) == (
        "/api/v1/things/<int:thing_id>", "v1.things.show_thing", "GET",
    )


@by_driver
def test_a_before_request_query_carries_the_route_flask_matched_first(driver):
    # Flask matches the URL when it pushes the request context, before before_request runs.
    assert site.test_client().get("/api/v1/things/3", headers={"x-driver": driver}).status_code == 200
    tags = pg.read_tags(sent_as("session_lookup"))
    assert (tags["route"], tags["controller"], tags["method"]) == (
        "/api/v1/things/<int:thing_id>", "v1.things.show_thing", "GET",
    )


@by_driver
def test_an_unmatched_request_sends_no_route_and_nothing_of_its_url(driver):
    response = site.test_client().get("/reset-password/abc123?token=s3cret", headers={"x-driver": driver})
    assert response.status_code == 404
    texts = [sent_as("session_lookup"), sent_as("in_view")]
    for text in texts:
        assert "abc123" not in text and "s3cret" not in text and "reset" not in text, text
        tags = pg.read_tags(text)
        assert tags["method"] == "GET"
        assert not {"route", "controller"} & set(tags), tags


# Another app, served under /shop by Werkzeug's DispatcherMiddleware, which
# moves the prefix from PATH_INFO to SCRIPT_NAME before the app matches.
shop = Flask(__name__)


@shop.route("/orders/<int:order_id>")
def show_shop_order(order_id):
    return {"id": select_as("mounted")}


mounting = Flask(__name__)
mounting.wsgi_app = DispatcherMiddleware(mounting.wsgi_app, {"/shop": shop})


@by_driver
def test_an_app_mounted_under_a_prefix_carries_the_prefix_in_its_route(driver):
    assert Client(mounting).get("/shop/orders/7", headers={"x-driver": driver}).json == {"id": 1}
    tags = pg.read_tags(sent_as("mounted"))
    assert (tags["route"], tags["controller"], tags["method"]) == (
        "/shop/orders/<int:order_id>", "show_shop_order", "GET",
    )


# A query with no app frame (scenario 10) is pinned in tests/psycopg*/: Flask sends no SQL of its own.
