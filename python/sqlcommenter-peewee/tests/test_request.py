"""Flask and FastAPI apps on Peewee: the request's route reaches Postgres with the call site.

Needs query-doctor-sqlcommenter (python/sqlcommenter-python) with Flask or FastAPI, and
SQLCOMMENTER_PG as in test_postgres.py.
"""
import asyncio
import os
import threading
import uuid

import peewee
import pytest

from query_doctor_sqlcommenter_peewee import instrument
from query_doctor_sqlcommenter_peewee._request import request_tags

from .test_postgres import (
    PEEWEE_4,
    PG,
    call_site,
    connect_params,
    database,
    qualname,
    read_tags,
    recorded,
    site,
)
from .test_statements import prepared_statements

pytest.importorskip("query_doctor_sqlcommenter")
needs_pg = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")
HERE = os.path.abspath(__file__)


def reset_pg_stat_statements():
    db = database("psycopg2")
    db.execute_sql("SELECT pg_stat_statements_reset()")
    db.close()


@pytest.fixture(autouse=True)
def fresh_pg_stat_statements():
    if PG:
        reset_pg_stat_statements()


def stored_text(pattern):
    text = recorded(pattern)
    # A doubled %% left in the stored text would break URL decoding.
    assert "%%" not in text
    return text


def stored_tags(pattern):
    return read_tags(stored_text(pattern))


# A path and query string that must never reach the comment.
UNMATCHED = "/reset-password/abc123?token=s3cret"


def test_outside_a_request_there_are_no_request_tags():
    assert request_tags() == []


@needs_pg
def test_a_query_after_a_request_has_ended_stores_no_request_keys():
    flask = pytest.importorskip("flask")
    db = database("psycopg")
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)

    @app.get("/health")
    def health():
        return "ok"

    assert app.test_client().get("/health").text == "ok"
    db.execute_sql(f"SELECT 1 AS {marker}")  # site: outside-request
    db.close()
    assert stored_tags(f"%{marker}%") == {
        "db_driver": "peewee",
        "file": site(HERE, "outside-request", "db.execute_sql"),
        "func_name": qualname(test_a_query_after_a_request_has_ended_stores_no_request_keys),
    }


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
    assert tags["func_name"] == qualname(update_order)


@needs_pg
def test_one_call_site_reached_from_two_flask_routes_sends_each_route():
    flask = pytest.importorskip("flask")
    db = database("psycopg2")
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)

    def count_orders():
        with db.connection_context():
            return db.execute_sql(f"SELECT 0 AS {marker}").fetchone()[0]  # site: two-flask-routes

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
        assert tags["file"] == site(HERE, "two-flask-routes", "db.execute_sql")
        assert tags["func_name"] == qualname(count_orders)
        reset_pg_stat_statements()
    assert seen == [
        ("/customers/<int:customer_id>/orders", "customer_orders", "GET"),
        ("/stores/<slug>/orders", "store_orders", "GET"),
    ]


@needs_pg
def test_a_prepared_statement_is_not_shared_between_two_routes():
    flask = pytest.importorskip("flask")
    # The test client serves both requests on this thread, so on one connection.
    db = database("psycopg")
    # 0 makes psycopg prepare every statement on first use.
    db.connection().prepare_threshold = 0
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)

    def count_orders():
        return db.execute_sql(f"SELECT 0 AS {marker} WHERE %s > 0", (1,)).fetchone()[0]  # site: prepared-routes

    @app.get("/customers/<int:customer_id>/orders")
    def customer_orders(customer_id):
        return {"count": count_orders()}

    @app.get("/stores/<slug>/orders")
    def store_orders(slug):
        return {"count": count_orders()}

    client = app.test_client()
    for path in ("/customers/3/orders", "/stores/north/orders") * 2:
        assert client.get(path).json == {"count": 0}
    texts = prepared_statements(db, marker)
    db.close()
    routes = sorted(read_tags(text)["route"] for text in texts)
    assert routes == ["/customers/<int:customer_id>/orders", "/stores/<slug>/orders"]
    assert {read_tags(text)["file"] for text in texts} == {site(HERE, "prepared-routes", "db.execute_sql")}


@needs_pg
def test_a_fastapi_endpoint_sends_its_route_controller_and_method():
    pytest.importorskip("fastapi")
    from contextlib import asynccontextmanager

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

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
        assert tags["func_name"] == qualname(endpoint)


@needs_pg
def test_concurrent_flask_requests_on_two_routes_keep_their_own_route():
    flask = pytest.importorskip("flask")
    db = database("psycopg2")
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)
    both_in = threading.Barrier(2, timeout=10)

    def run(sql):
        # Both requests are inside their views before either one queries.
        both_in.wait()
        with db.connection_context():
            return db.execute_sql(sql).fetchone()[0]  # site: concurrent-flask

    @app.get("/orders/<int:order_id>")
    def show_order(order_id):
        return {"id": run(f"SELECT {order_id} AS {marker}_orders")}

    @app.get("/carts/<int:cart_id>")
    def show_cart(cart_id):
        return {"id": run(f"SELECT {cart_id}, 0 AS {marker}_carts")}

    responses = {}

    def get(path):
        responses[path] = app.test_client().get(path).json

    threads = [threading.Thread(target=get, args=(path,)) for path in ("/orders/7", "/carts/3")]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert responses == {"/orders/7": {"id": 7}, "/carts/3": {"id": 3}}
    requests = (("orders", show_order, "/orders/<int:order_id>"), ("carts", show_cart, "/carts/<int:cart_id>"))
    for suffix, endpoint, route in requests:
        tags = stored_tags(f"%{marker}_{suffix}%")
        assert (tags["route"], tags["controller"], tags["method"]) == (route, endpoint.__name__, "GET")
        assert tags["file"] == site(HERE, "concurrent-flask", "db.execute_sql")
        assert tags["func_name"] == qualname(run)


@needs_pg
@pytest.mark.parametrize("endpoints", ["sync", "async"])
def test_concurrent_fastapi_requests_on_two_routes_keep_their_own_route(endpoints):
    pytest.importorskip("fastapi")
    if endpoints == "async" and not PEEWEE_4:
        pytest.skip("playhouse.pwasyncio arrived in Peewee 4")
    import httpx
    from fastapi import FastAPI
    from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

    marker = f"m_{uuid.uuid4().hex}"
    app = FastAPI()
    app.add_middleware(SQLCommenterMiddleware)
    db = database("psycopg2")
    # Sync endpoints run on worker threads, each with a copy of its request's context.
    both_in = threading.Barrier(2, timeout=10)
    state = {}

    def run(sql):
        both_in.wait()
        with db.connection_context():
            return db.execute_sql(sql).fetchone()[0]  # site: concurrent-fastapi-sync

    async def arun(sql):
        # Both requests are inside the middleware before either one queries.
        state["arrived"] += 1
        if state["arrived"] == 2:
            state["both_in"].set()
        await state["both_in"].wait()
        return (await state["db"].aexecute_sql(sql)).fetchone()[0]  # site: concurrent-fastapi-async

    if endpoints == "sync":

        @app.get("/orders/{order_id}")
        def show_order(order_id: int):
            return {"id": run(f"SELECT {order_id} AS {marker}_orders")}

        @app.get("/carts/{cart_id}")
        def show_cart(cart_id: int):
            return {"id": run(f"SELECT {cart_id}, 0 AS {marker}_carts")}

    else:

        @app.get("/orders/{order_id}")
        async def show_order(order_id: int):
            return {"id": await arun(f"SELECT {order_id} AS {marker}_orders")}

        @app.get("/carts/{cart_id}")
        async def show_cart(cart_id: int):
            return {"id": await arun(f"SELECT {cart_id}, 0 AS {marker}_carts")}

    async def main():
        if endpoints == "async":
            from playhouse.pwasyncio import AsyncPostgresqlDatabase

            name, params = connect_params()
            # Built inside the loop: on Python 3.9 asyncio objects bind to the current loop.
            state.update(arrived=0, both_in=asyncio.Event(), db=instrument(AsyncPostgresqlDatabase(name, **params)))
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            responses = await asyncio.gather(client.get("/orders/7"), client.get("/carts/3"))
        if endpoints == "async":
            await state["db"].close_pool()
        return [r.json() for r in responses]

    assert asyncio.run(main()) == [{"id": 7}, {"id": 3}]
    if endpoints == "sync":
        expected = (site(HERE, "concurrent-fastapi-sync", "db.execute_sql"), qualname(run))
    else:
        expected = (site(HERE, "concurrent-fastapi-async", 'state["db"].aexecute_sql'), qualname(arun))
    requests = (("orders", show_order, "/orders/{order_id}"), ("carts", show_cart, "/carts/{cart_id}"))
    for suffix, endpoint, route in requests:
        tags = stored_tags(f"%{marker}_{suffix}%")
        assert (tags["route"], tags["controller"], tags["method"]) == (route, endpoint.__name__, "GET")
        assert (tags["file"], tags["func_name"]) == expected



@needs_pg
@pytest.mark.parametrize("status", [404, 405])
def test_a_flask_request_no_route_matches_sends_its_method_and_nothing_of_its_url(status):
    flask = pytest.importorskip("flask")
    from importlib.metadata import version

    db = database("psycopg")
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)

    @app.before_request
    def load_session():
        with db.connection_context():
            db.execute_sql(f"SELECT 1 AS {marker}")  # site: flask-unmatched

    if status == 405:

        @app.put("/reset-password/<code>")
        def reset_password(code):
            return "ok"

    assert app.test_client().get(UNMATCHED).status_code == status
    text = stored_text(f"%{marker}%")
    assert "abc123" not in text and "s3cret" not in text
    assert read_tags(text) == {
        "db_driver": "peewee",
        "file": site(HERE, "flask-unmatched", "db.execute_sql"),
        "framework": f"flask:{version('flask')}",
        "func_name": qualname(load_session),
        "method": "GET",
    }


@needs_pg
@pytest.mark.parametrize("status", [404, 405])
def test_a_fastapi_request_no_route_matches_sends_its_method_and_nothing_of_its_url(status):
    pytest.importorskip("fastapi")
    from importlib.metadata import version

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

    db = database("psycopg")
    marker = f"m_{uuid.uuid4().hex}"
    app = FastAPI()

    @app.middleware("http")
    async def load_session(request, call_next):
        with db.connection_context():
            db.execute_sql(f"SELECT 1 AS {marker}")  # site: fastapi-unmatched
        return await call_next(request)

    app.add_middleware(SQLCommenterMiddleware)

    if status == 405:

        @app.put("/reset-password/{code}")
        def reset_password(code: str):
            return "ok"

    with TestClient(app) as client:
        assert client.get(UNMATCHED).status_code == status
    text = stored_text(f"%{marker}%")
    assert "abc123" not in text and "s3cret" not in text
    assert read_tags(text) == {
        "db_driver": "peewee",
        "file": site(HERE, "fastapi-unmatched", "db.execute_sql"),
        "framework": f"fastapi:{version('fastapi')}",
        "func_name": qualname(load_session),
        "method": "GET",
    }


@needs_pg
def test_a_flask_before_request_hook_sends_the_route_flask_matched_before_it_ran():
    flask = pytest.importorskip("flask")
    from importlib.metadata import version

    db = database("psycopg")
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)

    # Flask matches the URL when it pushes the request context, before any before_request hook.
    @app.before_request
    def load_session():
        with db.connection_context():
            db.execute_sql(f"SELECT 1 AS {marker}")  # site: flask-before-request

    @app.get("/orders/<int:order_id>")
    def show_order(order_id):
        return "ok"

    assert app.test_client().get("/orders/7?token=s3cret").text == "ok"
    text = stored_text(f"%{marker}%")
    assert "s3cret" not in text
    assert read_tags(text) == {
        "controller": "show_order",
        "db_driver": "peewee",
        "file": site(HERE, "flask-before-request", "db.execute_sql"),
        "framework": f"flask:{version('flask')}",
        "func_name": qualname(load_session),
        "method": "GET",
        "route": "/orders/<int:order_id>",
    }


@needs_pg
def test_a_fastapi_middleware_added_after_the_sqlcommenter_one_sends_no_request_keys():
    # Starlette runs the middleware added last first, so this one runs outside SQLCommenterMiddleware.
    pytest.importorskip("fastapi")
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

    db = database("psycopg")
    marker = f"m_{uuid.uuid4().hex}"
    app = FastAPI()
    app.add_middleware(SQLCommenterMiddleware)

    @app.middleware("http")
    async def load_session(request, call_next):
        with db.connection_context():
            db.execute_sql(f"SELECT 1 AS {marker}")  # site: fastapi-outer-middleware
        return await call_next(request)

    @app.get("/orders/{order_id}")
    def show_order(order_id: int):
        return "ok"

    with TestClient(app) as client:
        assert client.get("/orders/7").json() == "ok"
    assert read_tags(stored_text(f"%{marker}%")) == {
        "db_driver": "peewee",
        "file": site(HERE, "fastapi-outer-middleware", "db.execute_sql"),
        "func_name": qualname(load_session),
    }


@needs_pg
def test_a_flask_view_in_a_nested_blueprint_sends_the_route_with_both_prefixes():
    flask = pytest.importorskip("flask")
    db = database("psycopg")
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)
    api = flask.Blueprint("api", __name__, url_prefix="/api")
    items = flask.Blueprint("items", __name__, url_prefix="/items")

    @items.get("/<int:item_id>")
    def show_item(item_id):
        with db.connection_context():
            db.execute_sql(f"SELECT 1 AS {marker}")  # site: flask-blueprint
        return "ok"

    api.register_blueprint(items)
    app.register_blueprint(api)
    assert app.test_client().get("/api/items/5").text == "ok"
    tags = stored_tags(f"%{marker}%")
    assert (tags["route"], tags["controller"], tags["method"]) == ("/api/items/<int:item_id>", "api.items.show_item", "GET")
    assert tags["file"] == site(HERE, "flask-blueprint", "db.execute_sql")


@needs_pg
def test_a_flask_app_mounted_under_a_prefix_sends_the_route_with_the_prefix():
    flask = pytest.importorskip("flask")
    from werkzeug.middleware.dispatcher import DispatcherMiddleware
    from werkzeug.test import Client

    db = database("psycopg")
    marker = f"m_{uuid.uuid4().hex}"
    orders = flask.Flask(__name__)

    @orders.get("/orders/<int:order_id>")
    def show_order(order_id):
        with db.connection_context():
            db.execute_sql(f"SELECT 1 AS {marker}")  # site: flask-mounted
        return "ok"

    app = flask.Flask(__name__)
    app.wsgi_app = DispatcherMiddleware(app.wsgi_app, {"/v1": orders})
    assert Client(app).get("/v1/orders/7").text == "ok"
    tags = stored_tags(f"%{marker}%")
    assert (tags["route"], tags["controller"], tags["method"]) == ("/v1/orders/<int:order_id>", "show_order", "GET")


@needs_pg
def test_a_fastapi_endpoint_in_an_included_router_sends_the_route_with_its_prefixes():
    pytest.importorskip("fastapi")
    from fastapi import APIRouter, FastAPI
    from fastapi.testclient import TestClient
    from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

    db = database("psycopg")
    marker = f"m_{uuid.uuid4().hex}"
    app = FastAPI()
    app.add_middleware(SQLCommenterMiddleware)
    api = APIRouter(prefix="/api")
    items = APIRouter(prefix="/items")
    plain = APIRouter()

    def run():
        with db.connection_context():
            db.execute_sql(f"SELECT 1 AS {marker}")  # site: fastapi-router

    @items.get("/{item_id}")
    def show_item(item_id: int):
        run()

    @plain.get("/health/{check}")
    def health(check: str):
        run()

    api.include_router(items)
    app.include_router(api)
    app.include_router(plain)
    seen = []
    with TestClient(app) as client:
        # The comment does not change the queryid, so each request is read before the next.
        for path in ("/api/items/5", "/health/db"):
            assert client.get(path).status_code == 200
            tags = stored_tags(f"%{marker}%")
            seen.append((tags["route"], tags["controller"], tags["method"]))
            reset_pg_stat_statements()
    assert seen == [("/api/items/{item_id}", "show_item", "GET"), ("/health/{check}", "health", "GET")]


@needs_pg
def test_a_fastapi_endpoint_in_a_mounted_app_sends_the_route_with_the_mount_prefix():
    pytest.importorskip("fastapi")
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

    db = database("psycopg")
    marker = f"m_{uuid.uuid4().hex}"
    orders = FastAPI()

    @orders.get("/orders/{order_id}")
    def show_order(order_id: int):
        with db.connection_context():
            db.execute_sql(f"SELECT 1 AS {marker}")  # site: fastapi-mounted
        return "ok"

    app = FastAPI()
    app.add_middleware(SQLCommenterMiddleware)
    app.mount("/v1", orders)
    with TestClient(app) as client:
        assert client.get("/v1/orders/7").json() == "ok"
    tags = stored_tags(f"%{marker}%")
    assert (tags["route"], tags["controller"], tags["method"]) == ("/v1/orders/{order_id}", "show_order", "GET")


@needs_pg
def test_an_empty_route_name_is_left_out_rather_than_sent_empty():
    pytest.importorskip("fastapi")
    from importlib.metadata import version

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

    db = database("psycopg")
    marker = f"m_{uuid.uuid4().hex}"
    app = FastAPI()
    app.add_middleware(SQLCommenterMiddleware)

    # FastAPI keeps name="" as the route's name: an empty controller.
    @app.get("/orders/{order_id}", name="")
    def show_order(order_id: int):
        with db.connection_context():
            db.execute_sql(f"SELECT 1 AS {marker}")  # site: fastapi-empty-name
        return "ok"

    with TestClient(app) as client:
        assert client.get("/orders/7").json() == "ok"
    assert read_tags(stored_text(f"%{marker}%")) == {
        "db_driver": "peewee",
        "file": site(HERE, "fastapi-empty-name", "db.execute_sql"),
        "framework": f"fastapi:{version('fastapi')}",
        "func_name": qualname(show_order),
        "method": "GET",
        "route": "/orders/{order_id}",
    }
