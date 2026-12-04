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

## Tags

- `file`: `path:line` of the call, relative to the main module root (not the repository root, if they differ); otherwise absolute.
- `func_name`: last element of the import path, then the function as Go prints it: `handlers.loadUser`, `handlers.(*Server).ShowUser`. Closures and goroutines report the enclosing function; `[...]` is dropped.
- `db_driver`: always `database/sql`.

Frames from the standard library, `database/sql`, GORM (`gorm.io/`), ent (`entgo.io/`, and `ariga.io/atlas/` for migrations), bun (`github.com/uptrace/bun/`), sqlx (`github.com/jmoiron/sqlx/`), this package, the driver, files ending `.sql.go` or `.gen.go`, and packages passed to `WithSkipPackages` are passed over.

ent writes its generated code into your own module. When the build includes `entgo.io/ent`, a package named `ent` and each package directly below it, except `schema`, are passed over. The rule reads the import path, so it holds in a binary without sources. Only the path below your module root counts, so a module named `…/ent` keeps its own packages.

## Limits

- `DB.Prepare` statements are prepared again on each other connection they run on (`Tx.Stmt` too), naming the triggering call.
- With no application frame, only `db_driver` is written.
- Other query builders get named unless skipped.
- ent: if you generate into a package not named `ent` (`--target`), pass it to `WithSkipPackages`. Hand-written files inside the `ent` package are passed over too, so their statements name the function that called them. `client.Schema.Create` tags its statements with the function calling it.
- bun: `Comment()` and `bun.WithComment` write `/* … */` at the start of the statement. The tag still goes at the end; pg_stat_statements keeps both and Query Doctor reads the trailing one.
- GORM's `PrepareStmt: true` tags correctly, but a second call site sending identical SQL reuses the first site's statement and tag.
- `sql.Conn.Raw` hands you the wrapper; assert `interface{ Unwrap() driver.Conn }` to reach the driver's conn.
- pg_stat_statements keeps the first text it saw per statement, so call sites sending identical SQL share one tag.
- About 1 to 2 µs per statement (Apple M2 Max), mostly `runtime.Callers`.
