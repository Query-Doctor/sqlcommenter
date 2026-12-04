# query-doctor/sqlcommenter-eloquent

Adds a [SQLCommenter](https://google.github.io/sqlcommenter/) comment to every statement
Laravel's database layer sends, naming the file, line and method in your code that issued it.
That covers Eloquent models, the query builder and raw `DB::select` calls alike.

Laravel discovers the service provider on its own, so installing the package is the whole setup. A query issued at line 42 of
`/srv/app/app/Http/Controllers/OrderController.php`, inside `index`, reaches the database as:

```sql
select * from "orders" where "status" = $1/*db_driver='eloquent',file='%2Fsrv%2Fapp%2Fapp%2FHttp%2FControllers%2FOrderController.php%3A42',func_name='OrderController.index'*/
```

The values are encoded the way the other packages in this repository encode them, so a reader of
one reads the other.

## What it tags

- `file`: absolute path and line of the first stack frame that is your code. Frames under
  `vendor/` and from this package are skipped, and so are `public/index.php` and `artisan`: a
  query the framework issues itself, such as a session lookup, gets no `file` tag. PHP has no
  column.
- `func_name`: `ShortClassName.method`, or the function's name. Omitted at the top of a script
  and inside closures.
- `db_driver`: always `eloquent`.

A lazy load is tagged with the line that touched the relation, so an N+1 names the loop that
causes it. A statement that already ends in a comment is sent unchanged, and a trailing `;` stays
last.

Only the database sees the comment. Laravel's query log, `DB::listen` listeners and query
exceptions keep the statement as your code wrote it.

## How it hooks in

The service provider registers a connection resolver for each driver Laravel ships (`pgsql`,
`mysql`, `mariadb`, `sqlite`, `sqlsrv`). Each resolver builds Laravel's own connection class
with the `TagsStatements` trait added. A driver your app already registered a resolver for keeps
yours; add the trait to that connection class to get the tags:

```php
use QueryDoctor\SqlCommenter\Eloquent\TagsStatements;

class MyPostgresConnection extends \Illuminate\Database\PostgresConnection
{
    use TagsStatements;
}
```

Outside Laravel, with `illuminate/database` alone, call
`QueryDoctor\SqlCommenter\Eloquent\SqlCommenter::register()` before the first connection opens.

## Versions

PHP 8.2 or later. Tested with Laravel 12 and 13 against Postgres 17.

## Tests

```shell
composer install
vendor/bin/phpunit
```

The end-to-end tests need a Postgres with `pg_stat_statements` loaded, named in
`SQLCOMMENTER_PG` as `user:password@host:port/db`; without it they are skipped.
