"""End to end: a Flask view's query reaches Postgres with its route and the view's line."""
import os
import uuid
from importlib.metadata import version

from flask import Flask

from .. import pg
from ..cursors import commenter_connection

pytestmark = pg.needs_pg
HERE = os.path.abspath(__file__)
MARKER = f"m_{uuid.uuid4().hex}"

app = Flask(__name__)


@app.route("/orders/<int:order_id>")
def show_order(order_id):
    conn = commenter_connection()
    try:
        cur = conn.cursor()
        cur.execute(f"SELECT %s AS {MARKER}, '50%%' AS discount", (order_id,))
        return {"id": cur.fetchone()[0]}
    finally:
        conn.close()


def test_a_query_in_a_view_carries_the_route_and_the_view_line():
    pg.reset()
    assert app.test_client().get("/orders/7").json == {"id": 7}
    stored = pg.recorded(f"%{MARKER}%")
    assert "%%" not in stored
    tags = pg.read_tags(stored)
    assert tags["framework"] == f"flask:{version('flask')}"
    assert (tags["controller"], tags["route"], tags["method"]) == ("show_order", "/orders/<int:order_id>", "GET")
    line = show_order.__code__.co_firstlineno + 5
    assert pg.call_site(tags["file"]) == (HERE, line)
