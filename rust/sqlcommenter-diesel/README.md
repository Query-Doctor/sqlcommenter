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

## Prepared statements

diesel caches prepared statements by query type, not by SQL text. Each `tag!` call site declares its own type, so two call sites building the same query get separate statements, each with its own comment, and each adds one statement per connection. Queries diesel caches by SQL text (boxed queries) or never caches (`UPDATE`) are tagged the same way.

## Known limits

- `func_name` comes from `std::any::type_name`, whose output Rust does not guarantee across compiler versions.
- A helper that wraps `tag!` tags itself, not its callers.
- Only `limit` (which `first` uses) can follow `tag!`; other builder methods go inside it.
- Raw SQL that already ends in a comment is sent unchanged. A trailing `;` stays last; this uses diesel's hidden `QueryFragment::to_sql`. If diesel stops calling it, the comment lands after the `;`.
