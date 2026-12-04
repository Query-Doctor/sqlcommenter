"""End to end: a FastAPI endpoint's query reaches Postgres with its route and the endpoint's line."""
import os
import uuid

import fastapi
import pytest
from fastapi import FastAPI
from google.cloud.sqlcommenter.fastapi import SQLCommenterMiddleware
from starlette.testclient import TestClient

from .. import pg
from ..cursors import commenter_connection

pytestmark = pg.needs_pg
HERE = os.path.abspath(__file__)
MARKER = f"m_{uuid.uuid4().hex}"

app = FastAPI(title="Shop")
app.add_middleware(SQLCommenterMiddleware)


@app.get("/orders/{order_id}")
def show_order(order_id: int):
    # A sync endpoint: FastAPI runs it on a worker thread, with the request's context copied.
    conn = commenter_connection()
    try:
        cur = conn.cursor()
        cur.execute(f"SELECT %s AS {MARKER}, '50%%' AS discount", (order_id,))
        return {"id": cur.fetchone()[0]}
    finally:
        conn.close()


def test_a_query_in_an_endpoint_carries_the_route_and_the_endpoint_line():
    pg.reset()
    with TestClient(app) as client:
        assert client.get("/orders/7").json() == {"id": 7}
    stored = pg.recorded(f"%{MARKER}%")
    assert "%%" not in stored
    tags = pg.read_tags(stored)
    assert tags["framework"] == f"fastapi:{fastapi.__version__}"
    assert (tags["controller"], tags["route"], tags["method"]) == ("show_order", "/orders/{order_id}", "GET")
    line = show_order.__code__.co_firstlineno + 6
    assert pg.call_site(tags["file"]) == (HERE, line)


@app.get("/carts/{cart_id}")
async def show_cart(cart_id: int):
    import psycopg
    from google.cloud.sqlcommenter.psycopg.extension import CommenterCursorFactory

    factory = CommenterCursorFactory(base=psycopg.AsyncCursor)
    async with await psycopg.AsyncConnection.connect(cursor_factory=factory, **pg.connect_params()) as conn:
        cur = await conn.execute(f"SELECT %s AS {MARKER}_cart", (cart_id,))
        return {"id": (await cur.fetchone())[0]}


def test_a_query_in_an_async_endpoint_carries_the_route_and_the_endpoint_line():
    pytest.importorskip("psycopg")
    pg.reset()
    with TestClient(app) as client:
        assert client.get("/carts/3").json() == {"id": 3}
    tags = pg.read_tags(pg.recorded(f"%{MARKER}_cart%"))
    assert (tags["controller"], tags["route"], tags["method"]) == ("show_cart", "/carts/{cart_id}", "GET")
    line = show_cart.__code__.co_firstlineno + 7
    assert pg.call_site(tags["file"]) == (HERE, line)
