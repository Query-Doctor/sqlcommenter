# sqlcommenter-sqlx

Appends `/*db_driver='sqlx',file='…',func_name='…'*/` to every statement sent through an executor wrapped with `tag!`. Requires sqlx 0.9 with Postgres.

## Install

```toml
sqlcommenter-sqlx = { path = "rust/sqlcommenter-sqlx" }
```

## Usage

```rust
use sqlcommenter_sqlx::tag;

async fn load_user(pool: &sqlx::PgPool, id: i64) -> sqlx::Result<String> {
    sqlx::query_scalar("select name from users where id = $1")
        .bind(id)
        .fetch_one(tag!(pool)) // also tag!(&mut *conn), tag!(&mut *tx)
        .await
}
```

## Format

- `file`: `file!():line!():column!()` of the `tag!` call, e.g. `src/users.rs:6:20`. The path is the one rustc was given: relative to the cargo workspace root.
- `func_name`: the enclosing function, with async bodies and closures folded into it and the call site's module path removed: `load_user`, `UserRepo::find`, `<UserRepo as Repo>::get`, `outer::inner`. Paths from other modules stay whole.

The comment is built once per call site and cached. A statement prepared through `tag!` and run through another `tag!` carries the comment of the one that runs it.

## Route and method

With `sqlcommenter-axum` or `sqlcommenter-actix-web`, statements sent during a request also carry its `method` and `route` pattern, read when `tag!` runs. Spawned tasks need `carry`; see those READMEs.

## Known limits

- `func_name` comes from `std::any::type_name`, whose output Rust does not guarantee across compiler versions.
- A helper that wraps `tag!` tags itself, not its callers.
- Statements that already end in a comment are left unchanged.
- In a multi-statement `raw_sql`, only the last statement carries the comment.
- sqlx caches 100 prepared statements per connection, keyed by text. Every call site adds its own text, and every route that reaches it another, so one query used from many places fills the cache faster.
- Enables sqlx's `macros` feature: `Executor::describe` exists only with it.
