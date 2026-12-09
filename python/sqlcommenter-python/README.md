# sqlcommenter

Python modules for popular projects that add meta info to your SQL queries as comments.

 * [Django](#django)
 * [Flask](#flask)
 * [FastAPI](#fastapi)
 * [psycopg2](#psycopg2)
 * [psycopg 3](#psycopg-3)

## Install

The distribution is `query-doctor-sqlcommenter` and its modules live under
`query_doctor_sqlcommenter`, so it installs alongside Google's `google-cloud-sqlcommenter`.

Python 3.9 or later; Django 5.2 needs 3.10, Django 6 needs 3.12. Install the extra for your
framework or driver, plus `opentelemetry` to record the trace context:

```shell
pip install 'query-doctor-sqlcommenter[django]'     # or flask, fastapi, psycopg2, psycopg
pip install 'query-doctor-sqlcommenter[django,opentelemetry]'
```

Keys and values are encoded like JavaScript's `encodeURIComponent`, then `'` is escaped as
`\'`, byte for byte as python/sqlcommenter-sqlalchemy and python/sqlcommenter-peewee do. When
the driver %-formats the statement (psycopg2, psycopg and Django's backends, whenever there are
parameters), every `%` in the comment is sent as `%%`, so the database stores it once.

## Usage

### Django

Django 5.2 and 6.x. Add the app, which tags every query Django sends, and the middleware, which
adds the request's view, route and HTTP method:

```python
INSTALLED_APPS = [
    ...
    'query_doctor_sqlcommenter.django',
]

MIDDLEWARE = [
    'query_doctor_sqlcommenter.django.middleware.SqlCommenter',
    ...
]
```

A view at line 8 of `/srv/shop/catalog/views.py` that touches `book.author` for each book sends
one query for the books, then one per book for its author. Postgres stores the author query as:

```sql
SELECT "catalog_author"."id", "catalog_author"."name" FROM "catalog_author" WHERE "catalog_author"."id" = $1 LIMIT $2/*controller='books',file='%2Fsrv%2Fshop%2Fcatalog%2Fviews.py%3A8%3A34',framework='django%3A6.1.4',func_name='books',method='GET',route='%2Fbooks%2F'*/
```

- `file` is the path, line and column of the first stack frame that is your code; columns need
  Python 3.11. Frames from Django, this package, the standard library, anything under
  `site-packages` or `dist-packages`, the interpreter's scripts directory (`gunicorn`, `celery`,
  `django-admin`) and `manage.py` run as a script are skipped, so a query Django issues on its
  own, such as `manage.py migrate` or the session save after a view returns, has no `file`. A
  lazy-loaded relation names the line that touched it.
- `func_name` is the qualified name of the function holding that frame, or its bare name before
  Python 3.11. A lambda, comprehension or generator expression is named after the function that
  holds it, so a query in a `transaction.on_commit` lambda names the function that registered it.
  Omitted at module level, and in a lambda or comprehension before Python 3.11.
- `route` is the pattern from the site root, with the prefix of every `include()` in front, such
  as `/api/<str:version>/things/<int:pk>/`; `controller` is the view name with its namespace,
  such as `v:thing`. A query sent before Django resolves the URL, from a middleware, and every
  query of a request no URL matches carry `method` and no `controller` or `route`.
- Outside a request (management commands, Celery tasks, scripts that call `django.setup()`) the
  query carries `file`, `func_name` and `framework`, but no `controller`, `route` or `method`.
- The async ORM (`await Book.objects.aget(...)`) names the line that awaited it, as do
  `async for` over a queryset and `await anext(...)` on one.

Without the app, the middleware installs the wrapper when Django loads it to serve requests, so
requests are tagged, but a management command, which never loads middleware, sends its queries
untagged.

If you want the OpenTelemetry attributes included, you must set the
``SQLCOMMENTER_WITH_OPENTELEMETRY`` setting to ``True``.

### Flask

Flask 3. Nothing to register: inside a Flask request, the psycopg2 and psycopg cursors add
`framework`, the view's endpoint as `controller`, its URL rule as `route`, and the HTTP
`method`. The URL rule has the `url_prefix` of its blueprints in front, such as
`/api/v1/things/<int:thing_id>`, and the prefix an app is served under, such as the path given
to Werkzeug's `DispatcherMiddleware` (`/shop/orders/<int:order_id>`). Flask matches the URL
before `before_request` runs, so the queries there carry the route; a request no rule matches
carries `method` and no `controller` or `route`.

### FastAPI

Add the middleware, and the psycopg2 and psycopg cursors add `framework`, the endpoint's name as
`controller`, its path as `route` and the HTTP `method` to the queries an endpoint sends, sync
or async.
[python/sqlcommenter-sqlalchemy](../sqlcommenter-sqlalchemy/README.md) and
[python/sqlcommenter-peewee](../sqlcommenter-peewee/README.md) add the same request keys to
SQLAlchemy's and Peewee's statements, for FastAPI and for Flask.

```python
from fastapi import FastAPI
from query_doctor_sqlcommenter.fastapi import SQLCommenterMiddleware

app = FastAPI()

app.add_middleware(SQLCommenterMiddleware)
```

`route` is the full path pattern, with the prefixes of `include_router()` and the path of a
mounted app in front, such as `/api/v1/items/{item_id}` or `/shops/{shop_id}/orders/{order_id}`.
Add the middleware to the app you serve: a mounted app that has it alone sends its routes
without the mount's path, as Starlette gives a mounted app the path its mount matched
(`/shops/5`), not the mount's pattern. A request no route matches carries `method` and no
`route` or `controller`. The middleware matches the route as the request arrives, so a query
from a middleware added before it, which runs before FastAPI routes the request, carries the
route too.


### psycopg2

Use the provided cursor factory to generate database cursors. All queries executed with such
cursors will have the SQL comment appended to them.

```python
import psycopg2
from query_doctor_sqlcommenter.psycopg2.extension import CommenterCursorFactory

cursor_factory = CommenterCursorFactory(
    with_db_driver=True,
    with_dbapi_level=True,
    with_dbapi_threadsafety=True,
    with_driver_paramstyle=True,
    with_libpq_version=True,
    with_opentelemetry=True,
)
conn = psycopg2.connect(..., cursor_factory=cursor_factory)
cursor = conn.cursor()
cursor.execute(...) # comment will be added before execution
```

which will produce a backend log such as when viewed on Postgresql
```shell
2019-05-28 02:33:25.287 PDT [57302] LOG:  statement: SELECT * FROM
polls_question/*db_driver='psycopg2%3A2.9.10%20(dt%20dec%20pq3%20ext%20lo64)',
dbapi_level='2.0',dbapi_threadsafety='2',driver_paramstyle='pyformat',
file='%2Fsrv%2Fshop%2Fpolls.py%3A12%3A5',func_name='list_questions',
libpq_version='170000',traceparent='00-5bd66ef5095369c7b0d1f8f4bd33716a-c532cb4098ac3dd2-01',
tracestate='congo%3Dt61rcWkgMzE%2Crojo%3D00f067aa0ba902b7'*/
```

`execute` and `executemany` are tagged. `file` and `func_name` are found as for Django, skipping
psycopg2 and anything under `site-packages`, so a query sent through a library names the line of
your code that called the library. To extend another cursor class, pass it as `base`, for example
`CommenterCursorFactory(base=psycopg2.extras.RealDictCursor)`.

### psycopg 3

The same factory for psycopg 3, whose `execute`, `executemany` and `stream` are tagged, as is
`Connection.execute`, which uses the connection's cursor factory:

```python
import psycopg
from query_doctor_sqlcommenter.psycopg.extension import CommenterCursorFactory

conn = psycopg.connect(..., cursor_factory=CommenterCursorFactory())

# asyncio
conn = await psycopg.AsyncConnection.connect(
    ..., cursor_factory=CommenterCursorFactory(base=psycopg.AsyncCursor)
)

# named (server-side) cursors
conn.server_cursor_factory = CommenterCursorFactory(base=psycopg.ServerCursor)
```

A `psycopg.sql.Composed` statement is tagged as the text psycopg would send. A bytes statement is
sent unchanged.

## Options

With Django, each option translates to a Django setting by uppercasing it and prepending `SQLCOMMENTER_`. For example, `with_framework` is controlled by the django setting `SQLCOMMENTER_WITH_FRAMEWORK`.

| Options                   | Included by default? | Django                                                                                                                                                                       | psycopg2, psycopg 3                                                                                                                                                          |                          Notes                          |
| ------------------------- | :------------------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-----------------------------------------------------: |
| `with_framework`          |  :heavy_check_mark:  | [Django version](https://docs.djangoproject.com/en/stable/releases/)                                                                                                         | [Flask](https://flask.palletsprojects.com/) or [FastAPI](https://fastapi.tiangolo.com/) version |
| `with_controller`         |  :heavy_check_mark:  | [Django view](https://docs.djangoproject.com/en/stable/ref/urlresolvers/#django.urls.ResolverMatch.view_name)                                                                | Flask endpoint or FastAPI route name |
| `with_route`              |  :heavy_check_mark:  | [Django route](https://docs.djangoproject.com/en/stable/ref/urlresolvers/#django.urls.ResolverMatch.route) from the site root, such as `/books/<int:pk>/` | Flask URL rule or FastAPI path |
| `with_method`             |  :heavy_check_mark:  | HTTP method, such as `GET`                                                                                                                                                   | Flask or FastAPI request method                                                                                                                                              |
| `with_file`               |  :heavy_check_mark:  | `file` and `func_name`: the line of your code that sent the query                                                                                                          | `file` and `func_name`: the line of your code that sent the query                                                                                                          |                                                         |
| `with_app_name `          |                      | [Django app name](https://docs.djangoproject.com/en/stable/ref/urlresolvers/#django.urls.ResolverMatch.app_name)                                                             |                                                                                                                                                                              |
| `with_opentelemetry`      |                      | [W3C TraceContext.Traceparent](https://www.w3.org/TR/trace-context/#traceparent-field), [W3C TraceContext.Tracestate](https://www.w3.org/TR/trace-context/#tracestate-field) | [[1]](#1-opentelemetry)[[2]](#2-traceparent/tracestate) |
| `with_db_driver`          |                      | [Django DB engine](https://docs.djangoproject.com/en/stable/ref/settings/#engine)                                                                                            | [psycopg2 version](http://initd.org/psycopg/docs/)                                                                                                                           |
| `with_dbapi_threadsafety` |                      |                                                                                                                                                                              | [psycopg2 thread safety](http://initd.org/psycopg/docs/module.html#psycopg2.threadsafety)                                                                                    |
| `with_dbapi_level`        |                      |                                                                                                                                                                              | [psycopg2 api level](http://initd.org/psycopg/docs/module.html#psycopg2.apilevel)                                                                                            |
| `with_libpq_version`      |                      |                                                                                                                                                                              | [psycopg2 libpq version](http://initd.org/psycopg/docs/module.html#psycopg2.__libpq_version__)                                                                               |
| `with_driver_paramstyle`  |                      |                                                                                                                                                                              | [psycopg2 parameter style](http://initd.org/psycopg/docs/module.html#psycopg2.paramstyle)                                                                                    |

#### [1] `opentelemetry`

For `opentelemetry` to work correctly, note that [OpenTelemetry for
Python](https://github.com/open-telemetry/opentelemetry-python) must be
installed in the python environment.

#### [2] `traceparent/tracestate`
Because the W3C TraceContext's `traceparent` and `tracestate` are quite ephemeral per request, including these attributes can have a negative impact on query caching.
