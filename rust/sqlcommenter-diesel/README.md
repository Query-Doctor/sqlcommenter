# sqlcommenter-diesel

Appends `/*db_driver='diesel',file='…',func_name='…'*/` to every query wrapped with `tag!`. Tested with diesel 2.4 (`RunQueryDsl`) and diesel-async 0.10 (`diesel_async::RunQueryDsl`) on Postgres only.

## Install

```toml
sqlcommenter-diesel = { path = "rust/sqlcommenter-diesel" }
```

## Usage

```rust
use sqlcommenter_diesel::tag;

fn load_user(conn: &mut PgConnection, id: i32) -> QueryResult<String> {
    tag!(users::table.find(id).select(users::name)).first(conn)
}
```

`tag!` goes around the whole query: selects, tables, `insert_into`, `update`, `delete` and `sql_query`, run with `load`, `get_result(s)`, `first` or `execute`.

## Format

- `file`: `file!():line!():column!()` of the `tag!` call, e.g. `src/users.rs:6:5`, relative to the cargo workspace root.
- `func_name`: the enclosing function, with async bodies and closures folded into it and the call site's module path removed: `load_user`, `UserRepo::find`, `<UserRepo as Repo>::get`.

## Route and method

With `sqlcommenter-axum` or `sqlcommenter-actix-web`, queries tagged during a request also carry its `method` and `route` pattern, read when `tag!` runs. A blocking connection used from `spawn_blocking` or `web::block` needs `carry_fn` around the closure; see those READMEs.

## Prepared statements

diesel caches a statement by query type when it can, which would send the first call site's or route's comment for every later one. A tagged query reports no static type, so diesel caches it by SQL text: one statement per call site and route per connection. diesel then renders the SQL on every execution to look it up.

## Known limits

- `func_name` comes from `std::any::type_name`, whose output Rust does not guarantee across compiler versions.
- A helper that wraps `tag!` tags itself, not its callers.
- Only `limit` (which `first` uses) can follow `tag!`; other builder methods go inside it.
- Raw SQL that already ends in a comment is sent unchanged. A trailing `;` stays last; this uses diesel's hidden `QueryFragment::to_sql`. If diesel stops calling it, the comment lands after the `;`.
