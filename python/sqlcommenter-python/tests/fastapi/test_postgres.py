"""End to end: a FastAPI endpoint's query reaches Postgres with its route and the endpoint's line."""
import asyncio
import os
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor

import fastapi
import httpx
import pytest
from fastapi import FastAPI
from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware
from starlette.testclient import TestClient

from .. import cursors, pg
from ..cursors import commenter_async_connection, commenter_connection

pytestmark = pg.needs_pg
by_driver = pytest.mark.parametrize("driver", cursors.DRIVERS)
HERE = os.path.abspath(__file__)
MARKER = f"m_{uuid.uuid4().hex}"

app = FastAPI(title="Shop")
app.add_middleware(SQLCommenterMiddleware)
meeting = None


def select(driver, value):
    conn = commenter_connection(driver)
    try:
        cur = conn.cursor()
        cur.execute(f"SELECT %s AS {MARKER}, '50%%' AS discount", (value,))
        return cur.fetchone()[0]
    finally:
        conn.close()


@app.get("/orders/{order_id}")
def show_order(order_id: int, driver: str):
    # A sync endpoint: FastAPI runs it on a worker thread, with the request's context copied.
    conn = commenter_connection(driver)
    try:
        cur = conn.cursor()
        cur.execute(f"SELECT %s AS {MARKER}, '50%%' AS discount", (order_id,))
        return {"id": cur.fetchone()[0]}
    finally:
        conn.close()


@app.get("/carts/{cart_id}")
@app.get("/wishlists/{cart_id}")
def show_list(cart_id: int, driver: str):
    if meeting is not None:
        meeting.wait()
    return {"id": select(driver, cart_id)}


@app.get("/async-carts/{cart_id}")
@app.get("/async-wishlists/{cart_id}")
async def show_list_async(cart_id: int):
    if meeting is not None:
        await meeting.await_all()
    async with await commenter_async_connection() as conn:
        cur = await conn.execute(f"SELECT %s AS {MARKER}_cart", (cart_id,))
        return {"id": (await cur.fetchone())[0]}


class AsyncMeeting:
    """Holds each request until both are in their endpoints. asyncio.Barrier is 3.11 and later."""

    def __init__(self):
        self.arrived = 0
        self.everyone = asyncio.Event()

    async def await_all(self):
        self.arrived += 1
        if self.arrived == 2:
            self.everyone.set()
        await asyncio.wait_for(self.everyone.wait(), 10)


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
def test_a_query_in_an_endpoint_carries_the_route_and_the_endpoint_line(driver):
    with TestClient(app) as client:
        assert client.get(f"/orders/7?driver={driver}").json() == {"id": 7}
    stored = pg.recorded(f"%{MARKER}%")
    assert "%%" not in stored
    tags = pg.read_tags(stored)
    assert tags["framework"] == f"fastapi:{fastapi.__version__}"
    assert (tags["controller"], tags["route"], tags["method"]) == ("show_order", "/orders/{order_id}", "GET")
    pg.assert_site(tags, HERE, pg.line_of(show_order, "cur.execute"), at="cur.execute", func_name="show_order")


def test_a_query_in_an_async_endpoint_carries_the_route_and_the_endpoint_line():
    pytest.importorskip("psycopg")
    with TestClient(app) as client:
        assert client.get("/async-carts/3").json() == {"id": 3}
    tags = pg.read_tags(pg.recorded(f"%{MARKER}_cart%"))
    assert (tags["controller"], tags["route"], tags["method"]) == (
        "show_list_async", "/async-carts/{cart_id}", "GET",
    )
    pg.assert_site(
        tags, HERE, pg.line_of(show_list_async, "await conn.execute"), at="await conn.execute",
        func_name="show_list_async",
    )


@by_driver
def test_two_routes_through_one_call_site_each_carry_their_own_route(driver):
    with TestClient(app) as client:
        for path, route in (("/carts/1", "/carts/{cart_id}"), ("/wishlists/2", "/wishlists/{cart_id}")):
            # pg_stat_statements keeps one text for both routes' statements, so one route at a time.
            pg.reset()
            assert client.get(f"{path}?driver={driver}").status_code == 200
            tags = pg.tags_of(f"%{MARKER}%")
            assert (tags["route"], tags["controller"], tags["method"]) == (route, "show_list", "GET")
            assert_selected(tags)


@by_driver
def test_a_query_outside_a_request_and_after_one_carries_no_request_keys(driver):
    with TestClient(app) as client:
        assert client.get(f"/carts/1?driver={driver}").status_code == 200
    cursors.sent.clear()
    select(driver, 1)
    [tags] = by_route().values()
    assert not {"framework", "controller", "route", "method", "app_name"} & set(tags), tags
    assert_selected(tags)


@by_driver
def test_concurrent_requests_on_worker_threads_keep_their_own_route(driver):
    global meeting
    # Both requests wait for each other inside the endpoint, so both are in flight at once.
    meeting = threading.Barrier(2, timeout=10)
    with TestClient(app) as client, ThreadPoolExecutor(max_workers=2) as executor:
        paths = [f"/carts/1?driver={driver}", f"/wishlists/2?driver={driver}"]
        assert [r.json() for r in executor.map(client.get, paths)] == [{"id": 1}, {"id": 2}]
    sent = by_route()
    assert sorted(sent) == ["/carts/{cart_id}", "/wishlists/{cart_id}"]
    for tags in sent.values():
        assert_selected(tags)


def test_concurrent_async_requests_keep_their_own_route():
    pytest.importorskip("psycopg")

    async def both():
        global meeting
        meeting = AsyncMeeting()
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://shop") as client:
            return await asyncio.gather(client.get("/async-carts/1"), client.get("/async-wishlists/2"))

    assert [r.json() for r in asyncio.run(both())] == [{"id": 1}, {"id": 2}]
    sent = by_route()
    assert sorted(sent) == ["/async-carts/{cart_id}", "/async-wishlists/{cart_id}"]
    for tags in sent.values():
        assert tags["controller"] == "show_list_async"
        pg.assert_site(
            tags, HERE, pg.line_of(show_list_async, "await conn.execute"), at="await conn.execute",
            func_name="show_list_async",
        )


# A query with no app frame (scenario 10) is pinned in tests/psycopg*/: FastAPI sends no SQL of its own.
