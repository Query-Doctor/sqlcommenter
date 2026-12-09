# query-doctor-sqlcommenter-peewee

Adds a [SQLCommenter](https://google.github.io/sqlcommenter/) comment to every statement a
Peewee Postgres database sends through `execute_sql`, naming the file, line and function in your
code that issued it.

```python
from peewee import PostgresqlDatabase
from query_doctor_sqlcommenter_peewee import instrument

db = instrument(PostgresqlDatabase("app", user="app", host="db"))
```

`instrument` takes `PostgresqlDatabase` and its subclasses: `PooledPostgresqlDatabase`,
`PostgresqlExtDatabase`, `Psycopg3Database` and Peewee 4's `AsyncPostgresqlDatabase`. It also
takes a `DatabaseProxy`, and instruments whatever the proxy is initialized with. Other databases
raise `TypeError`. A query issued at line 42 of `/srv/app/orders.py`, inside
`OrderService.list_orders`, reaches Postgres as:

```sql
SELECT ... /*db_driver='peewee',file='%2Fsrv%2Fapp%2Forders.py%3A42%3A9',func_name='OrderService.list_orders'*/
```

The values are encoded the way the Node packages in this repository encode them, so a reader of
one reads the other.

## What it tags

- `file`: absolute path, line and column of the first stack frame that is your code. Frames
  from `peewee.py`, `playhouse`, this package, the standard library, the interpreter's scripts
  directory (`bin/gunicorn`, `bin/flask`) and anything under `site-packages` or
  `dist-packages` are skipped. Columns need Python 3.11 or later; before that the value is
  `path:line`.
- `func_name`: the qualified name of the function holding that frame (`OrderService.list_orders`).
  A lambda or comprehension is named after the function holding it. Before Python 3.11 the
  name is the bare function name (`list_orders`), and a lambda or generator expression has
  none. Omitted at module level.
- `db_driver`: always `peewee`.

Touching a foreign key that is not loaded yet (`order.customer`) runs a query; its `file` is
the line that touched it.

A statement that already ends in a comment is sent unchanged.

## Request keys

With [query-doctor-sqlcommenter](../sqlcommenter-python/README.md) installed, a statement sent
inside a Flask request, or a FastAPI request served through its `SQLCommenterMiddleware`, also
carries the request's `route`, `method`, `controller` (the Flask endpoint or FastAPI route name)
and `framework`. This package does not depend on it; without it there are no request keys.
This holds in FastAPI's sync endpoints, and in async endpoints that query through Peewee 4's
`AsyncPostgresqlDatabase`.
A request no route matches sends `method` and `framework` only, and nothing of its path or
query string.

```python
from fastapi import FastAPI
from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

app = FastAPI()
app.add_middleware(SQLCommenterMiddleware)
```

Add `SQLCommenterMiddleware` after your other middleware. Starlette runs the middleware added
last first, so a middleware added after it, such as a session lookup, runs before the request
keys are set, and its statements carry none. A Flask `before_request` hook gets the route:
Flask matches the URL before the hooks run.

The route is the full pattern: it holds the prefixes of nested Flask blueprints and of FastAPI's
`include_router` (`/api/items/{item_id}`), and the path of a mounted app, under Werkzeug's
`DispatcherMiddleware` or FastAPI's `app.mount` (`/v1/orders/{order_id}`). With FastAPI, add the
middleware to the app you serve: a mounted app that has it alone sends its routes without the
mount's path.

## What it does not tag

The hook is `Database.execute_sql`, which every model query, `Model.raw` and direct
`execute_sql` call goes through, plus the connection's `execute_iter` that the asyncio
database's `iterate()` streams through. Peewee sends `BEGIN`, `COMMIT` and `ROLLBACK` on the
cursor directly, so those statements carry no comment.

## Drivers

Tested against Postgres 17 with psycopg2 and psycopg 3 on Peewee 3.19 and 4, and with asyncpg
through Peewee 4's `playhouse.pwasyncio`.

## Tests

```shell
python -m venv .venv && .venv/bin/pip install -e '.[test]'
.venv/bin/python -m pytest
```

The request-key tests are skipped unless query-doctor-sqlcommenter is installed, with Flask and
FastAPI. opentelemetry-api 1.46 breaks every FastAPI 0.165 request, so pin it below that:

```shell
.venv/bin/pip install -e ../sqlcommenter-python flask fastapi httpx 'opentelemetry-api<1.46'
```

The end-to-end tests need a Postgres with `pg_stat_statements` loaded, named in
`SQLCOMMENTER_PG` as `user:password@host:port/db`; without it they are skipped. CI sets
`SQLCOMMENTER_REQUIRE_PG=1`, which makes a missing `SQLCOMMENTER_PG` fail the run instead.
