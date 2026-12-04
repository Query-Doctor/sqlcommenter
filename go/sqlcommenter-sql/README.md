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

## Tags

- `file`: `path:line` of the call, relative to the main module root (not the repository root, if they differ); otherwise absolute.
- `func_name`: last element of the import path, then the function as Go prints it: `handlers.loadUser`, `handlers.(*Server).ShowUser`. Closures and goroutines report the enclosing function; `[...]` is dropped.
- `db_driver`: always `database/sql`.

Frames from the standard library, `database/sql`, GORM (`gorm.io/`), this package, the driver, files ending `.sql.go` or `.gen.go`, and packages passed to `WithSkipPackages` are passed over.

## Limits

- `DB.Prepare` statements are prepared again on each other connection they run on (`Tx.Stmt` too), naming the triggering call.
- With no application frame, only `db_driver` is written.
- Other query builders get named unless skipped.
- GORM's `PrepareStmt: true` tags correctly, but a second call site sending identical SQL reuses the first site's statement and tag.
- `sql.Conn.Raw` hands you the wrapper; assert `interface{ Unwrap() driver.Conn }` to reach the driver's conn.
- pg_stat_statements keeps the first text it saw per statement, so call sites sending identical SQL share one tag.
- About 1 to 2 µs per statement (Apple M2 Max), mostly `runtime.Callers`.
