# sqlcommenter-tokio-postgres

Appends `/*db_driver='tokio-postgres',file='…',func_name='…'*/` to SQL written with `sql!`. tokio-postgres has no hook before a statement is sent, so the tag goes on the SQL text, which works with a `Client`, a `Transaction`, `GenericClient`, deadpool-postgres and bb8-postgres connections, and deadpool's `prepare_cached`.

## Install

```toml
sqlcommenter-tokio-postgres = { path = "rust/sqlcommenter-tokio-postgres" }
```

## Usage

```rust
use sqlcommenter_tokio_postgres::{caller_comment, sql, tag_sql};

async fn load_user(client: &tokio_postgres::Client, id: i32) -> Result<String, tokio_postgres::Error> {
    let row = client.query_one(sql!("select name from users where id = $1"), &[&id]).await?;
    Ok(row.get(0))
}
// SQL built at run time: client.query(&tag_sql(&text, &caller_comment!()), &[])
```

`sql!` takes a compile-time constant (literal, `const`, `concat!`); a run-time value does not compile. Its result borrows a temporary: use it in the statement or `let` that calls it, never as a return value.

## Format

- `file`: `file!():line!():column!()` of the `sql!` call (`src/users.rs:6:30`), relative to the cargo workspace root.
- `func_name`: the enclosing function, with async bodies and closures folded in and the call site's module path removed: `load_user`, `UserRepo::find`, `<UserRepo as Repo>::get`.

## Route and method

With `sqlcommenter-axum` or `sqlcommenter-actix-web`, statements written during a request also carry its `method` and `route` pattern, and `sql!` builds its text on each call. Spawned tasks need `carry`; see those READMEs.

## Known limits

- `func_name` comes from `std::any::type_name`, whose output Rust does not guarantee across compiler versions.
- SQL not passed through `sql!` or `tag_sql` goes untagged, including the `BEGIN` and `COMMIT` tokio-postgres sends itself.
- `sql!(Self::QUERY)` does not compile; write the type name.
- A helper that wraps `sql!` tags itself, not its callers.
- A prepared `Statement` carries the tag of the function and request that prepared it.
- deadpool's `prepare_cached` keys by text, so one SQL string used from two call sites, or reached from two routes, is cached twice per connection.
- In a multi-statement `batch_execute` or `simple_query`, only the last statement carries the comment.
