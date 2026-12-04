"""Flask and FastAPI apps on SQLAlchemy: the request's route reaches Postgres with the call site.

Needs query-doctor-sqlcommenter (python/sqlcommenter-python) with Flask or FastAPI, and
SQLCOMMENTER_PG as in test_postgres.py.
"""
import asyncio
import os
import uuid

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from sqlcommenter_sqlalchemy import instrument
from sqlcommenter_sqlalchemy._request import request_tags

from .test_postgres import PG, call_site, read_tags, recorded

pytest.importorskip("google.cloud.sqlcommenter")
needs_pg = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")
HERE = os.path.abspath(__file__)


@pytest.fixture(autouse=True)
def fresh_pg_stat_statements():
    if PG:
        with sa.create_engine(f"postgresql+psycopg2://{PG}").connect() as conn:
            conn.exec_driver_sql("SELECT pg_stat_statements_reset()")


def stored_tags(marker):
    text = recorded(f"postgresql+psycopg2://{PG}", marker)
    # A doubled %% left in the stored text would break URL decoding.
    assert "%%" not in text
    return read_tags(text)


def test_outside_a_request_there_are_no_request_tags():
    assert request_tags() == []


@needs_pg
def test_a_flask_view_sends_its_route_controller_and_method():
    flask = pytest.importorskip("flask")
    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)

    @app.route("/orders/<int:order_id>", methods=["POST"])
    def update_order(order_id):
        with engine.connect() as conn:
            return {"id": conn.execute(sa.text(f"SELECT :id AS {marker}, '50%'"), {"id": order_id}).scalar()}

    assert app.test_client().post("/orders/7").json == {"id": 7}
    tags = stored_tags(marker)
    assert (tags["route"], tags["controller"], tags["method"]) == ("/orders/<int:order_id>", "update_order", "POST")
    assert tags["framework"].startswith("flask:")
    assert call_site(tags["file"]) == (HERE, update_order.__code__.co_firstlineno + 3)


@needs_pg
def test_a_fastapi_endpoint_sends_its_route_controller_and_method():
    pytest.importorskip("fastapi")
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from google.cloud.sqlcommenter.fastapi import SQLCommenterMiddleware

    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    async_engine = instrument(create_async_engine(f"postgresql+asyncpg://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    app = FastAPI()
    app.add_middleware(SQLCommenterMiddleware)

    @app.get("/orders/{order_id}")
    def show_order(order_id: int):
        # Sync endpoints run on a worker thread, with the request's context copied.
        with engine.connect() as conn:
            return {"id": conn.execute(sa.text(f"SELECT :id AS {marker}_sync"), {"id": order_id}).scalar()}

    @app.get("/carts/{cart_id}")
    async def show_cart(cart_id: int):
        # The async engine runs the statement in a greenlet of this task.
        async with async_engine.connect() as conn:
            result = await conn.execute(sa.text(f"SELECT CAST(:id AS int) AS {marker}_async"), {"id": cart_id})
            return {"id": result.scalar()}

    with TestClient(app) as client:
        assert client.get("/orders/7").json() == {"id": 7}
        assert client.get("/carts/3").json() == {"id": 3}
    asyncio.run(async_engine.dispose())

    endpoints = (("sync", show_order, "/orders/{order_id}"), ("async", show_cart, "/carts/{cart_id}"))
    for suffix, endpoint, route in endpoints:
        tags = stored_tags(f"{marker}_{suffix}")
        assert (tags["route"], tags["controller"], tags["method"]) == (route, endpoint.__name__, "GET")
        assert tags["framework"].startswith("fastapi:")
        assert call_site(tags["file"]) == (HERE, endpoint.__code__.co_firstlineno + 4)
