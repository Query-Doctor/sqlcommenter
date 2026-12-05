# pgxcommenter

Tags every statement sent through pgx v5 used directly (`*pgxpool.Pool`, `*pgx.Conn`, `pgx.Tx`) with the Go function that sent it:

```sql
SELECT name FROM products WHERE id = $1/*db_driver='pgx',file='catalog%2Fcatalog.go%3A20',func_name='catalog.(*Catalog).ShowProduct'*/
```

## Install

```sh
go get github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/pgxcommenter
```

## Usage

```go
db := pgxcommenter.Wrap(pool) // or a *pgx.Conn or a pgx.Tx
q := store.New(db)            // generated code's DBTX for pgx/v5

tx, err := db.Begin(ctx) // a tagged pgx.Tx
q.WithTx(tx).AddStock(ctx, arg)
```

## Tags

`file` and `func_name` have the [database/sql wrapper's format](../README.md#tags); `db_driver` is `pgx`. `route` and `method` come from the `ctx` of each call, filled in by the [router middleware](../README.md#route-and-method); `Prepare` leaves them out, since the statement can outlive the request. Frames from `github.com/jackc/`, from every other module the build downloaded, files ending `.sql.go` or `.gen.go`, and `Queries` methods in `batch.go` are passed over.

## Limits

- A `pgx.Tx` not from `db.Begin` or `db.BeginTx` bypasses tagging when passed to `WithTx`; wrap it with `WrapTx`. `tx.Conn()` is untagged.
- `CopyFrom` is untagged: pgx writes the `COPY` statement itself.
- SQL without whitespace is taken for a prepared statement's name and sent unchanged. A name containing whitespace gets tagged and fails.
- `SendBatch` tags every queued statement with the function that called `SendBatch`.
- pgx's default statement cache keeps 512 statements per connection, keyed by text. Identical SQL from N call sites becomes N entries, each prepared once per connection. Past 512, the least recently used is deallocated and prepared again on next use.
- `Prepare(ctx, sql, sql)` names the statement after its tagged text, so a call sending that SQL from another site doesn't use it.
- About 0.6 µs per statement (Apple M2 Max), 2.3 to 3.5 µs without the per-call-site cache.
