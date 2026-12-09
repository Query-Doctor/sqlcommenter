# sqlcommenter-sql

Wraps a `database/sql` driver so every statement ends with a comment naming the Go function that sent it:

```sql
SELECT name FROM users WHERE id = $1/*db_driver='database%2Fsql',file='handlers%2Fusers.go%3A42',func_name='handlers.(*Server).ShowUser'*/
```

## Install

```sh
go get github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql
```

## Usage

```go
import (
	_ "github.com/jackc/pgx/v5/stdlib"
	sqlcommenter "github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql"
)

db, err := sqlcommenter.Open("pgx", dsn)
// or: sql.OpenDB(sqlcommenter.WrapConnector(connector))
```

For pgx used directly, see [pgxcommenter](pgxcommenter/README.md).

### ent, bun and sqlx

Build each one on the wrapped `*sql.DB`, as below (tested with pgx's stdlib connector). `ent.Open`, `sqlx.Open` and `sqlx.Connect` call `sql.Open` with a driver name, so they tag only under a name registered with `sql.Register(name, sqlcommenter.WrapDriver(d))`; for Postgres `ent.Open` accepts only the name `postgres`, and sqlx needs `sqlx.BindDriver(name, sqlx.DOLLAR)` for a name it doesn't know. That route and bun's `pgdriver` connector are untested.

```go
db := sql.OpenDB(sqlcommenter.WrapConnector(connector))

client := ent.NewClient(ent.Driver(entsql.OpenDB(dialect.Postgres, db))) // ent
bdb := bun.NewDB(db, pgdialect.New())                                     // bun
xdb := sqlx.NewDb(db, "pgx")                                              // sqlx: "pgx" selects $1 placeholders
```

## Route and method

Statements sent during a request can carry its route pattern and HTTP method. Add the middleware for your router, and pass the request's context to `ExecContext`, `QueryContext` or pgx:

| Router | Middleware | Module |
| --- | --- | --- |
| net/http `ServeMux` | `route.Middleware(mux)(handler)` | this one |
| chi v5 | `r.Use(chiroute.Middleware)` | `…/sqlcommenter-sql/route/chiroute` |
| gin | `r.Use(ginroute.Middleware())` | `…/sqlcommenter-sql/route/ginroute` |
| Echo v4 | `e.Use(echoroute.Middleware())` | `…/sqlcommenter-sql/route/echoroute` |
| gorilla/mux | `r.Use(gorillaroute.Middleware)` | `…/sqlcommenter-sql/route/gorillaroute` |

```go
mux := http.NewServeMux()
mux.HandleFunc("GET /users/{id}", showUser) // showUser runs db.QueryRowContext(r.Context(), …)
http.ListenAndServe(addr, route.Middleware(mux)(mux))
```

```sql
SELECT name FROM users WHERE id = $1/*db_driver='database%2Fsql',file='handlers%2Fusers.go%3A42',func_name='handlers.showUser',method='GET',route='%2Fusers%2F%7Bid%7D'*/
```

`route.Middleware(mux)` can also wrap middleware that ends in `mux`, such as `auth(mux)`, so that the statements that middleware sends carry the route too. Middleware that changes the path goes outside it, as in `http.StripPrefix("/v1", route.Middleware(mux)(mux))`: the pattern is looked up before the request reaches the middleware it wraps. On chi, for the same reason, register middleware that changes the routing path, such as `middleware.StripSlashes`, before `chiroute.Middleware`. In the other order, the route is the pattern the unchanged path matches.

Each router module has its own `go.mod`, so this module depends on no router. Any other router can call `route.NewContext(ctx, pattern, method)`.

`route` is the router's own pattern syntax (`/users/{id}`, `/users/:id`), with the method and host of a `ServeMux` pattern removed. A request that matches no route, and a statement whose context carries no request, get neither key.

## Tags

- `file`: `path:line` of the call, relative to the main module root (not the repository root, if they differ); otherwise absolute.
- `func_name`: last element of the import path, then the function as Go prints it: `handlers.loadUser`, `handlers.(*Server).ShowUser`. Closures and goroutines report the enclosing function; `[...]` is dropped.
- `db_driver`: always `database/sql`.
- `method`, `route`: see [Route and method](#route-and-method).

Frames from the standard library, `database/sql`, GORM (`gorm.io/`), ent (`entgo.io/`, and `ariga.io/atlas/` for migrations), bun (`github.com/uptrace/bun/`), sqlx (`github.com/jmoiron/sqlx/`), this package, the driver, files ending `.sql.go` or `.gen.go`, and packages passed to `WithSkipPackages` are passed over. So is every module the build downloaded: a statement a query builder or another library sends is tagged with the line of your code that called it, or with `db_driver` alone when the library sends it from a goroutine of its own. A module built from a local directory, through a `replace` or a `go.work` workspace, counts as your code.

ent writes its generated code into your own module. When the build includes `entgo.io/ent`, a package named `ent` and each package directly below it, except `schema`, are passed over. The rule reads the import path, so it holds in a binary without sources. Only the path below your module root counts, so a module named `…/ent` keeps its own packages.

## Limits

- Route and method:
  - Prepared statements (`PrepareContext`, `Stmt`, GORM's `PrepareStmt`) leave them out, since they can outlive the request. So does a driver with none of the `Execer` and `Queryer` interfaces, because database/sql then prepares every statement.
  - Each route a call site serves is a separate statement text, so drivers cache one prepared statement per route. pg_stat_statements ignores comments when it groups statements: it keeps the route of the first request it saw.
  - net/http: a `ServeMux` behind `http.StripPrefix` in another is a handler to the outer one, so statements carry the outer pattern (`/api/`) for any request below it. Wrap the outer mux only: wrapping the inner one too gives the inner pattern without its prefix (`/items/{id}`).
  - gin: passing `c` instead of `c.Request.Context()` works only with `ContextWithFallback`.
  - Echo v5 is not supported. `Pre` middleware runs before routing, so it sees no route.
  - Echo: a request below a group with middleware that matches none of its routes carries the group's catch-all route, `/api/*`, which Echo registers so that the group's middleware runs. So does a request a `RouteNotFound` route serves. Nothing of the URL is sent.
  - 0.2 to 0.5 µs more per statement that carries them (Apple M2 Max).

- `DB.Prepare` statements are prepared again on each other connection they run on (`Tx.Stmt` too), naming the triggering call.
- With no application frame, only `db_driver` is written.
- ent: if you generate into a package not named `ent` (`--target`), pass it to `WithSkipPackages`. Hand-written files inside the `ent` package are passed over too, so their statements name the function that called them. `client.Schema.Create` tags its statements with the function calling it.
- bun: `Comment()` and `bun.WithComment` write `/* … */` at the start of the statement. The tag still goes at the end; pg_stat_statements keeps both and Query Doctor reads the trailing one.
- GORM's `PrepareStmt: true` tags correctly, but a second call site sending identical SQL reuses the first site's statement and tag.
- `sql.Conn.Raw` hands you the wrapper; assert `interface{ Unwrap() driver.Conn }` to reach the driver's conn.
- pg_stat_statements keeps the first text it saw per statement, so call sites sending identical SQL share one tag.
- About 1 to 2 µs per statement (Apple M2 Max), mostly `runtime.Callers`.
