# query-doctor-sqlcommenter-peewee

Adds a [SQLCommenter](https://google.github.io/sqlcommenter/) comment to every statement a
Peewee Postgres database sends through `execute_sql`, naming the file, line and function in your
code that issued it.

```python
from peewee import PostgresqlDatabase
from sqlcommenter_peewee import instrument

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
  Before Python 3.11 it is the bare function name (`list_orders`). Omitted at module level,
  in lambdas, in generator expressions, and in list, set and dict comprehensions before
  Python 3.12.
- `db_driver`: always `peewee`.

Touching a foreign key that is not loaded yet (`order.customer`) runs a query; its `file` is
the line that touched it.

A statement that already ends in a comment is sent unchanged.

## What it does not tag

The hook is `Database.execute_sql`, which every model query, `Model.raw` and direct
`execute_sql` call goes through. Peewee sends `BEGIN`, `COMMIT` and `ROLLBACK` on the cursor
directly, and the asyncio database's `iterate()` streams through its connection, so those
statements carry no comment.

## Drivers

Tested against Postgres 17 with psycopg2 and psycopg 3 on Peewee 3.19 and 4, and with asyncpg
through Peewee 4's `playhouse.pwasyncio`.

## Tests

```shell
python -m venv .venv && .venv/bin/pip install -e '.[test]'
.venv/bin/python -m pytest
```

The end-to-end tests need a Postgres with `pg_stat_statements` loaded, named in
`SQLCOMMENTER_PG` as `user:password@host:port/db`; without it they are skipped.
