"""Flask and FastAPI apps on Peewee: the request's route reaches Postgres with the call site.

Needs query-doctor-sqlcommenter (python/sqlcommenter-python) with Flask or FastAPI, and
SQLCOMMENTER_PG as in test_postgres.py.
"""
import os
import uuid

import peewee
import pytest

from sqlcommenter_peewee import instrument
from sqlcommenter_peewee._request import request_tags

from .test_postgres import PEEWEE_4, PG, call_site, connect_params, database, read_tags, recorded

pytest.importorskip("google.cloud.sqlcommenter")
needs_pg = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")
HERE = os.path.abspath(__file__)
REQUEST_KEYS = {"controller", "framework", "method", "route"}


def reset_pg_stat_statements():
    db = database("psycopg2")
    db.execute_sql("SELECT pg_stat_statements_reset()")
    db.close()


@pytest.fixture(autouse=True)
def fresh_pg_stat_statements():
    if PG:
        reset_pg_stat_statements()


def stored_tags(pattern):
    text = recorded(pattern)
    # A doubled %% left in the stored text would break URL decoding.
    assert "%%" not in text
    return read_tags(text)


def test_outside_a_request_there_are_no_request_tags():
    assert request_tags() == []


@needs_pg
def test_a_query_outside_a_request_stores_no_request_keys():
    db = database("psycopg")
    marker = f"m_{uuid.uuid4().hex}"
    db.execute_sql(f"SELECT 1 AS {marker}")
    db.close()
    tags = stored_tags(f"%{marker}%")
    assert "file" in tags
    assert not REQUEST_KEYS & tags.keys()


@needs_pg
def test_a_flask_view_sends_its_route_controller_and_method():
    flask = pytest.importorskip("flask")
    db = database("psycopg")
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)

    @app.route("/orders/<int:order_id>", methods=["POST"])
    def update_order(order_id):
        with db.connection_context():
            return {"id": db.execute_sql(f"SELECT %s AS {marker}, '50%%'", (order_id,)).fetchone()[0]}

    assert app.test_client().post("/orders/7").json == {"id": 7}
    tags = stored_tags(f"%{marker}%")
    assert (tags["route"], tags["controller"], tags["method"]) == ("/orders/<int:order_id>", "update_order", "POST")
    assert tags["framework"].startswith("flask:")
    assert call_site(tags["file"]) == (HERE, update_order.__code__.co_firstlineno + 3)


@needs_pg
def test_one_call_site_reached_from_two_flask_routes_sends_each_route():
    flask = pytest.importorskip("flask")
    db = database("psycopg2")
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)

    def count_orders():
        with db.connection_context():
            return db.execute_sql(f"SELECT 0 AS {marker}").fetchone()[0]

    @app.get("/customers/<int:customer_id>/orders")
    def customer_orders(customer_id):
        return {"count": count_orders()}

    @app.get("/stores/<slug>/orders")
    def store_orders(slug):
        return {"count": count_orders()}

    # The comment does not change the queryid, so pg_stat_statements keeps only the
    # first text; each request is read before the next one is sent.
    client = app.test_client()
    seen = []
    for path in ("/customers/3/orders", "/stores/north/orders"):
        assert client.get(path).json == {"count": 0}
        tags = stored_tags(f"%{marker}%")
        seen.append((tags["route"], tags["controller"], tags["method"]))
        assert call_site(tags["file"]) == (HERE, count_orders.__code__.co_firstlineno + 2)
        reset_pg_stat_statements()
    assert seen == [
        ("/customers/<int:customer_id>/orders", "customer_orders", "GET"),
        ("/stores/<slug>/orders", "store_orders", "GET"),
    ]


@needs_pg
def test_a_fastapi_endpoint_sends_its_route_controller_and_method():
    pytest.importorskip("fastapi")
    from contextlib import asynccontextmanager

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from google.cloud.sqlcommenter.fastapi import SQLCommenterMiddleware

    db = database("psycopg")
    suffix = uuid.uuid4().hex[:12]
    async_db = None

    class Cart(peewee.Model):
        name = peewee.TextField()

        class Meta:
            table_name = f"cart_{suffix}"

    @asynccontextmanager
    async def lifespan(app):
        # Built inside the app's loop: on Python 3.9 its asyncio.Lock binds to the current loop.
        nonlocal async_db
        if PEEWEE_4:
            from playhouse.pwasyncio import AsyncPostgresqlDatabase

            name, params = connect_params()
            async_db = instrument(AsyncPostgresqlDatabase(name, **params))
            Cart.bind(async_db)
            await async_db.acreate_tables([Cart])
            await async_db.run(Cart.create, name="a")
        yield
        if PEEWEE_4:
            await async_db.adrop_tables([Cart])
            await async_db.close_pool()

    app = FastAPI(lifespan=lifespan)
    app.add_middleware(SQLCommenterMiddleware)

    @app.get("/orders/{order_id}")
    def show_order(order_id: int):
        # Sync endpoints run on a worker thread, with the request's context copied.
        with db.connection_context():
            return {"id": db.execute_sql(f"SELECT %s AS m_{suffix}", (order_id,)).fetchone()[0]}

    @app.get("/carts/{cart_id}")
    async def show_cart(cart_id: int):
        # Peewee runs the query in a greenlet that shares this task's context.
        carts = await async_db.list(Cart.select().where(Cart.id == cart_id))
        return {"name": carts[0].name}

    with TestClient(app) as client:
        assert client.get("/orders/7").json() == {"id": 7}
        if PEEWEE_4:
            assert client.get("/carts/1").json() == {"name": "a"}

    endpoints = [(show_order, "/orders/{order_id}", f"%m_{suffix}%", 4)]
    if PEEWEE_4:
        endpoints.append((show_cart, "/carts/{cart_id}", f'%FROM "cart_{suffix}" AS%', 3))
    for endpoint, route, pattern, offset in endpoints:
        tags = stored_tags(pattern)
        assert (tags["route"], tags["controller"], tags["method"]) == (route, endpoint.__name__, "GET")
        assert tags["framework"].startswith("fastapi:")
        assert call_site(tags["file"]) == (HERE, endpoint.__code__.co_firstlineno + offset)
