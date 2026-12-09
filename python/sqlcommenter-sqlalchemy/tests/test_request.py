"""Flask and FastAPI apps on SQLAlchemy: the request's route reaches Postgres with the call site.

Needs query-doctor-sqlcommenter (python/sqlcommenter-python) with Flask or FastAPI, and
SQLCOMMENTER_PG as in test_postgres.py.
"""
import asyncio
import os
import threading
import uuid

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from query_doctor_sqlcommenter_sqlalchemy import instrument
from query_doctor_sqlcommenter_sqlalchemy._request import request_tags

from .test_postgres import PG, call_site, qualname, read_tags, recorded, site
from .test_statements import prepared_statements

pytest.importorskip("query_doctor_sqlcommenter")
needs_pg = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")
HERE = os.path.abspath(__file__)


def reset_pg_stat_statements():
    with sa.create_engine(f"postgresql+psycopg2://{PG}").connect() as conn:
        conn.exec_driver_sql("SELECT pg_stat_statements_reset()")


@pytest.fixture(autouse=True)
def fresh_pg_stat_statements():
    if PG:
        reset_pg_stat_statements()


def stored_text(marker):
    text = recorded(f"postgresql+psycopg2://{PG}", marker)
    # A doubled %% left in the stored text would break URL decoding.
    assert "%%" not in text
    return text


def stored_tags(marker):
    return read_tags(stored_text(marker))


# A path and query string that must never reach the comment.
UNMATCHED = "/reset-password/abc123?token=s3cret"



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
    assert tags["func_name"] == qualname(update_order)


@needs_pg
def test_a_fastapi_endpoint_sends_its_route_controller_and_method():
    pytest.importorskip("fastapi")
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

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
        assert tags["func_name"] == qualname(endpoint)


@needs_pg
def test_a_query_after_a_request_has_ended_sends_no_request_keys():
    flask = pytest.importorskip("flask")
    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)

    @app.get("/health")
    def health():
        return "ok"

    assert app.test_client().get("/health").text == "ok"
    with engine.connect() as conn:
        conn.execute(sa.text(f"SELECT 1 AS {marker}"))  # site: outside-request
    assert stored_tags(marker) == {
        "db_driver": "sqlalchemy",
        "file": site(HERE, "outside-request", "conn.execute"),
        "func_name": qualname(test_a_query_after_a_request_has_ended_sends_no_request_keys),
    }


@needs_pg
def test_one_call_site_reached_from_two_flask_routes_sends_each_route():
    flask = pytest.importorskip("flask")
    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)

    def count_orders():
        with engine.connect() as conn:
            return conn.execute(sa.text(f"SELECT 0 AS {marker}")).scalar()  # site: two-flask-routes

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
        tags = stored_tags(marker)
        seen.append((tags["route"], tags["controller"], tags["method"]))
        assert tags["file"] == site(HERE, "two-flask-routes", "conn.execute")
        assert tags["func_name"] == qualname(count_orders)
        reset_pg_stat_statements()
    assert seen == [
        ("/customers/<int:customer_id>/orders", "customer_orders", "GET"),
        ("/stores/<slug>/orders", "store_orders", "GET"),
    ]


@needs_pg
def test_a_prepared_statement_is_not_shared_between_two_routes():
    # SQLAlchemy's asyncpg dialect keeps each connection's prepared statements across
    # requests, keyed by text. psycopg drops its own at every rollback, so it has none to share.
    pytest.importorskip("fastapi")
    import httpx
    from fastapi import FastAPI
    from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

    marker = f"m_{uuid.uuid4().hex}"
    statement = sa.select(sa.literal_column("0").label(marker)).where(sa.bindparam("v", type_=sa.Integer) > 0)
    app = FastAPI()
    app.add_middleware(SQLCommenterMiddleware)
    state = {}

    async def count_orders():
        async with state["engine"].connect() as conn:
            return (await conn.execute(statement, {"v": 1})).scalar()  # site: prepared-routes

    @app.get("/customers/{customer_id}/orders")
    async def customer_orders(customer_id: int):
        return {"count": await count_orders()}

    @app.get("/stores/{slug}/orders")
    async def store_orders(slug: str):
        return {"count": await count_orders()}

    async def main():
        # One pooled connection, so both routes go through one statement cache.
        state["engine"] = instrument(create_async_engine(f"postgresql+asyncpg://{PG}", pool_size=1, max_overflow=0))
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            for path in ("/customers/3/orders", "/stores/north/orders") * 2:
                assert (await client.get(path)).json() == {"count": 0}
        async with state["engine"].connect() as conn:
            texts = await conn.run_sync(prepared_statements, marker)
        await state["engine"].dispose()
        return texts

    texts = asyncio.run(main())
    routes = sorted(read_tags(text)["route"] for text in texts)
    assert routes == ["/customers/{customer_id}/orders", "/stores/{slug}/orders"]
    assert {read_tags(text)["file"] for text in texts} == {site(HERE, "prepared-routes", "await conn.execute")}


@needs_pg
def test_concurrent_fastapi_requests_on_two_routes_keep_their_own_route():
    pytest.importorskip("fastapi")
    import httpx
    from fastapi import FastAPI
    from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

    marker = f"m_{uuid.uuid4().hex}"
    app = FastAPI()
    app.add_middleware(SQLCommenterMiddleware)
    state = {}

    async def run(sql):
        # Both requests are inside the middleware before either one queries.
        state["arrived"] += 1
        if state["arrived"] == 2:
            state["both_in"].set()
        await state["both_in"].wait()
        async with state["engine"].connect() as conn:
            return (await conn.execute(sa.text(sql))).scalar()  # site: concurrent-fastapi

    @app.get("/orders/{order_id}")
    async def show_order(order_id: int):
        return {"id": await run(f"SELECT {order_id} AS {marker}_orders")}

    @app.get("/carts/{cart_id}")
    async def show_cart(cart_id: int):
        return {"id": await run(f"SELECT {cart_id}, 0 AS {marker}_carts")}

    async def main():
        # Built inside the loop: on Python 3.9 an asyncio.Event binds to the current loop.
        state.update(arrived=0, both_in=asyncio.Event())
        state["engine"] = instrument(create_async_engine(f"postgresql+asyncpg://{PG}"))
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            responses = await asyncio.gather(client.get("/orders/7"), client.get("/carts/3"))
        await state["engine"].dispose()
        return [r.json() for r in responses]

    assert asyncio.run(main()) == [{"id": 7}, {"id": 3}]
    requests = (("orders", show_order, "/orders/{order_id}"), ("carts", show_cart, "/carts/{cart_id}"))
    for suffix, endpoint, route in requests:
        tags = stored_tags(f"{marker}_{suffix}")
        assert (tags["route"], tags["controller"], tags["method"]) == (route, endpoint.__name__, "GET")
        assert tags["file"] == site(HERE, "concurrent-fastapi", "await conn.execute")
        assert tags["func_name"] == qualname(run)


@needs_pg
def test_concurrent_flask_requests_on_two_routes_keep_their_own_route():
    flask = pytest.importorskip("flask")
    engine = instrument(sa.create_engine(f"postgresql+psycopg2://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)
    both_in = threading.Barrier(2, timeout=10)

    def run(sql):
        # Both requests are inside their views before either one queries.
        both_in.wait()
        with engine.connect() as conn:
            return conn.execute(sa.text(sql)).scalar()  # site: concurrent-flask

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
        tags = stored_tags(f"{marker}_{suffix}")
        assert (tags["route"], tags["controller"], tags["method"]) == (route, endpoint.__name__, "GET")
        assert tags["file"] == site(HERE, "concurrent-flask", "conn.execute")
        assert tags["func_name"] == qualname(run)



@needs_pg
@pytest.mark.parametrize("status", [404, 405])
def test_a_flask_request_no_route_matches_sends_its_method_and_nothing_of_its_url(status):
    flask = pytest.importorskip("flask")
    from importlib.metadata import version

    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)

    @app.before_request
    def load_session():
        with engine.connect() as conn:
            conn.execute(sa.text(f"SELECT 1 AS {marker}"))  # site: flask-unmatched

    if status == 405:

        @app.put("/reset-password/<code>")
        def reset_password(code):
            return "ok"

    assert app.test_client().get(UNMATCHED).status_code == status
    text = stored_text(marker)
    assert "abc123" not in text and "s3cret" not in text
    assert read_tags(text) == {
        "db_driver": "sqlalchemy",
        "file": site(HERE, "flask-unmatched", "conn.execute"),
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

    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    app = FastAPI()

    @app.middleware("http")
    async def load_session(request, call_next):
        with engine.connect() as conn:
            conn.execute(sa.text(f"SELECT 1 AS {marker}"))  # site: fastapi-unmatched
        return await call_next(request)

    app.add_middleware(SQLCommenterMiddleware)

    if status == 405:

        @app.put("/reset-password/{code}")
        def reset_password(code: str):
            return "ok"

    with TestClient(app) as client:
        assert client.get(UNMATCHED).status_code == status
    text = stored_text(marker)
    assert "abc123" not in text and "s3cret" not in text
    assert read_tags(text) == {
        "db_driver": "sqlalchemy",
        "file": site(HERE, "fastapi-unmatched", "conn.execute"),
        "framework": f"fastapi:{version('fastapi')}",
        "func_name": qualname(load_session),
        "method": "GET",
    }


@needs_pg
def test_a_flask_before_request_hook_sends_the_route_flask_matched_before_it_ran():
    flask = pytest.importorskip("flask")
    from importlib.metadata import version

    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)

    # Flask matches the URL when it pushes the request context, before any before_request hook.
    @app.before_request
    def load_session():
        with engine.connect() as conn:
            conn.execute(sa.text(f"SELECT 1 AS {marker}"))  # site: flask-before-request

    @app.get("/orders/<int:order_id>")
    def show_order(order_id):
        return "ok"

    assert app.test_client().get("/orders/7?token=s3cret").text == "ok"
    text = stored_text(marker)
    assert "s3cret" not in text
    assert read_tags(text) == {
        "controller": "show_order",
        "db_driver": "sqlalchemy",
        "file": site(HERE, "flask-before-request", "conn.execute"),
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

    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    app = FastAPI()
    app.add_middleware(SQLCommenterMiddleware)

    @app.middleware("http")
    async def load_session(request, call_next):
        with engine.connect() as conn:
            conn.execute(sa.text(f"SELECT 1 AS {marker}"))  # site: fastapi-outer-middleware
        return await call_next(request)

    @app.get("/orders/{order_id}")
    def show_order(order_id: int):
        return "ok"

    with TestClient(app) as client:
        assert client.get("/orders/7").json() == "ok"
    assert read_tags(stored_text(marker)) == {
        "db_driver": "sqlalchemy",
        "file": site(HERE, "fastapi-outer-middleware", "conn.execute"),
        "func_name": qualname(load_session),
    }


@needs_pg
def test_a_flask_view_in_a_nested_blueprint_sends_the_route_with_both_prefixes():
    flask = pytest.importorskip("flask")
    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    app = flask.Flask(__name__)
    api = flask.Blueprint("api", __name__, url_prefix="/api")
    items = flask.Blueprint("items", __name__, url_prefix="/items")

    @items.get("/<int:item_id>")
    def show_item(item_id):
        with engine.connect() as conn:
            conn.execute(sa.text(f"SELECT 1 AS {marker}"))  # site: flask-blueprint
        return "ok"

    api.register_blueprint(items)
    app.register_blueprint(api)
    assert app.test_client().get("/api/items/5").text == "ok"
    tags = stored_tags(marker)
    assert (tags["route"], tags["controller"], tags["method"]) == ("/api/items/<int:item_id>", "api.items.show_item", "GET")
    assert tags["file"] == site(HERE, "flask-blueprint", "conn.execute")


@needs_pg
def test_a_flask_app_mounted_under_a_prefix_sends_the_route_with_the_prefix():
    flask = pytest.importorskip("flask")
    from werkzeug.middleware.dispatcher import DispatcherMiddleware
    from werkzeug.test import Client

    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    orders = flask.Flask(__name__)

    @orders.get("/orders/<int:order_id>")
    def show_order(order_id):
        with engine.connect() as conn:
            conn.execute(sa.text(f"SELECT 1 AS {marker}"))  # site: flask-mounted
        return "ok"

    app = flask.Flask(__name__)
    app.wsgi_app = DispatcherMiddleware(app.wsgi_app, {"/v1": orders})
    assert Client(app).get("/v1/orders/7").text == "ok"
    tags = stored_tags(marker)
    assert (tags["route"], tags["controller"], tags["method"]) == ("/v1/orders/<int:order_id>", "show_order", "GET")


@needs_pg
def test_a_fastapi_endpoint_in_an_included_router_sends_the_route_with_its_prefixes():
    pytest.importorskip("fastapi")
    from fastapi import APIRouter, FastAPI
    from fastapi.testclient import TestClient
    from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    app = FastAPI()
    app.add_middleware(SQLCommenterMiddleware)
    api = APIRouter(prefix="/api")
    items = APIRouter(prefix="/items")
    plain = APIRouter()

    def run():
        with engine.connect() as conn:
            conn.execute(sa.text(f"SELECT 1 AS {marker}"))  # site: fastapi-router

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
            tags = stored_tags(marker)
            seen.append((tags["route"], tags["controller"], tags["method"]))
            reset_pg_stat_statements()
    assert seen == [("/api/items/{item_id}", "show_item", "GET"), ("/health/{check}", "health", "GET")]


@needs_pg
def test_a_fastapi_endpoint_in_a_mounted_app_sends_the_route_with_the_mount_prefix():
    pytest.importorskip("fastapi")
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    orders = FastAPI()

    @orders.get("/orders/{order_id}")
    def show_order(order_id: int):
        with engine.connect() as conn:
            conn.execute(sa.text(f"SELECT 1 AS {marker}"))  # site: fastapi-mounted
        return "ok"

    app = FastAPI()
    app.add_middleware(SQLCommenterMiddleware)
    app.mount("/v1", orders)
    with TestClient(app) as client:
        assert client.get("/v1/orders/7").json() == "ok"
    tags = stored_tags(marker)
    assert (tags["route"], tags["controller"], tags["method"]) == ("/v1/orders/{order_id}", "show_order", "GET")


@needs_pg
def test_an_empty_route_name_is_left_out_rather_than_sent_empty():
    pytest.importorskip("fastapi")
    from importlib.metadata import version

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    marker = f"m_{uuid.uuid4().hex}"
    app = FastAPI()
    app.add_middleware(SQLCommenterMiddleware)

    # FastAPI keeps name="" as the route's name: an empty controller.
    @app.get("/orders/{order_id}", name="")
    def show_order(order_id: int):
        with engine.connect() as conn:
            conn.execute(sa.text(f"SELECT 1 AS {marker}"))  # site: fastapi-empty-name
        return "ok"

    with TestClient(app) as client:
        assert client.get("/orders/7").json() == "ok"
    assert read_tags(stored_text(marker)) == {
        "db_driver": "sqlalchemy",
        "file": site(HERE, "fastapi-empty-name", "conn.execute"),
        "framework": f"fastapi:{version('fastapi')}",
        "func_name": qualname(show_order),
        "method": "GET",
        "route": "/orders/{order_id}",
    }
