# query-doctor/sqlcommenter-doctrine

Adds a [SQLCommenter](https://google.github.io/sqlcommenter/) comment to every statement
Doctrine sends, naming the file, line and method in your code that issued it. It is a DBAL
driver middleware, so it covers the ORM, DQL, both query builders and raw DBAL calls alike.

A query issued at line 42 of `/srv/app/src/Controller/OrderController.php`, inside `index`,
reaches the database as:

```sql
SELECT t0.id AS id_1 FROM orders t0 WHERE t0.status = $1/*db_driver='doctrine',file='%2Fsrv%2Fapp%2Fsrc%2FController%2FOrderController.php%3A42',func_name='OrderController.index'*/
```

The values are encoded the way the other packages in this repository encode them, so a reader of
one reads the other.

## Setup

### Symfony

Register the middleware as a service tagged `doctrine.middleware`:

```yaml
# config/services.yaml
services:
    QueryDoctor\SqlCommenter\Doctrine\Middleware:
        tags: [doctrine.middleware]
```

The tag applies it to every DBAL connection; `{ name: doctrine.middleware, connection: default }`
limits it to one. With `autoconfigure` on, DoctrineBundle tags any service implementing
`Doctrine\DBAL\Driver\Middleware` by itself, and the explicit tag still registers it only once.

### Plain Doctrine

Pass the middleware in the DBAL configuration the connection is built with:

```php
use Doctrine\DBAL\Configuration;
use Doctrine\DBAL\DriverManager;
use QueryDoctor\SqlCommenter\Doctrine\Middleware;

$config = new Configuration();
$config->setMiddlewares([new Middleware()]);
$connection = DriverManager::getConnection($params, $config);
$entityManager = new EntityManager($connection, $ormConfig);
```

## What it tags

- `file`: absolute path and line of the first stack frame that is your code. Skipped:
  - frames under `vendor/` and from this package;
  - Doctrine's generated proxy classes (`__CG__*.php`, in whatever proxy directory you set);
  - code Symfony compiles under `var/cache/`: the container, lazy services and Twig templates.
    A query a template sets off is tagged with the controller line that rendered it;
  - `public/index.php` and `bin/console`: a query the framework issues itself, such as a session
    lookup, gets no `file` tag.

  PHP has no column.
- `func_name`: `ShortClassName.method`, or the function's name. Omitted at the top of a script
  and inside closures.
- `db_driver`: always `doctrine`.

A lazy load is tagged with the line that touched the association, so an N+1 names the loop that
causes it. With lazy ghosts (ORM 3, or ORM 2 with them enabled) and PHP 8.4's native lazy
objects, a load starts inside the entity, where its getter first reads a property. That line is the
same for every load of the entity, so the tag names the line that called the getter instead.
Doctrine's own proxy classes in ORM 2 already start the load at that line.

A statement that already ends in a comment is sent unchanged, and a trailing `;` stays last.

## Cost

Each statement collects one backtrace without arguments. A native lazy load collects a second
one with arguments, to tell which entity is loading.

## Versions

PHP 8.2 or later, DBAL 3.10 or 4. Tested against Postgres 17 with ORM 2.20 on DBAL 3, and ORM 3 on
DBAL 3 and 4, in each of the ORM's lazy-loading modes.

## Tests

```shell
composer install
vendor/bin/phpunit
```

The end-to-end tests need a Postgres with `pg_stat_statements` loaded, named in
`SQLCOMMENTER_PG` as `user:password@host:port/db`; without it they are skipped.
`SQLCOMMENTER_LAZY_MODES` (for example `ghost,native`) makes the run fail when the installed ORM
can't build one of the lazy-loading modes listed.
