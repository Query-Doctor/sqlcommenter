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

## Tags

- `file`: `path:line` of the call, relative to the main module root (not the repository root, if they differ); otherwise absolute.
- `func_name`: last element of the import path, then the function as Go prints it: `handlers.loadUser`, `handlers.(*Server).ShowUser`. Closures and goroutines report the enclosing function; `[...]` is dropped.
- `db_driver`: always `database/sql`.

Frames from the standard library, `database/sql`, this package, the driver, files ending `.sql.go` or `.gen.go`, and packages passed to `WithSkipPackages` are passed over.

## Limits

- `DB.Prepare` statements are prepared again on each other connection they run on, and `Tx.Stmt` too; that preparation names the triggering call.
- With no application frame on the stack (`go q.GetUser(ctx, id)` straight into generated code), only `db_driver` is written.
- A query builder between your code and `database/sql` gets named unless you skip it.
- `sql.Conn.Raw` hands you the wrapper; assert `interface{ Unwrap() driver.Conn }` to reach the driver's conn.
- pg_stat_statements keeps the first text it saw per statement, so call sites sending identical SQL share one tag.
- About 1 to 2 µs per statement (Apple M2 Max), mostly `runtime.Callers`.
