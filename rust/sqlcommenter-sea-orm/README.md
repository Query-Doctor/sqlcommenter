# sqlcommenter-sea-orm

Appends `/*db_driver='sea-orm',file='…',func_name='…'*/` to every statement sent through a connection wrapped with `tag!`. Requires sea-orm 2.0.

## Install

```toml
sqlcommenter-sea-orm = { path = "rust/sqlcommenter-sea-orm" }
```

## Usage

```rust
use sqlcommenter_sea_orm::tag;

async fn find_user(db: &DatabaseConnection, id: i32) -> Result<Option<user::Model>, DbErr> {
    user::Entity::find_by_id(id).one(tag!(db)).await // also tag!(&txn), tag!(db).query_one_raw(stmt)
}
```

## Format

- `file`: `file!():line!():column!()` of the `tag!` call, e.g. `src/users.rs:11:38`, relative to the cargo workspace root.
- `func_name`: the enclosing function, with async bodies and closures folded into it and the call site's module path removed: `find_user`, `OrderRepo::refund_largest`.

## Route and method

With `sqlcommenter-axum` or `sqlcommenter-actix-web`, statements sent through a `tag!` written during a request also carry its `method` and `route` pattern, as does a transaction begun from it. Spawned tasks need `carry`; see those READMEs.

## Transactions

`tag!(db).begin()` and `tag!(db).transaction(…)` return a transaction whose statements carry that `tag!`'s comment. A statement sent through its own `tag!(txn)` carries that one instead. This is also how the 2.0 nested `save`/`insert`/`update`/`delete`, which open their own transaction, get tagged.

## Known limits

- `tag!` expands to a reference to a temporary. Paginators and streams outlive the statement, so bind it first: `let db = tag!(db);`.
- A helper that wraps `tag!` tags itself, not its callers.
- A statement sent through a transaction without its own `tag!(txn)` carries the `file` and `func_name` of the `tag!` that began the transaction. When a transaction is passed to another function, write `tag!(txn)` at each call there, or its statements name the function that began it.
- Statements that already end in a comment are left unchanged.
- `BEGIN`, `COMMIT` and savepoints are not tagged.
- Can't wrap RBAC's `RestrictedConnection`: it refuses raw statements, and the wrapper sends every statement raw.
- In a multi-statement `execute_unprepared`, only the last statement carries the comment.
- `func_name` comes from `std::any::type_name`, whose output Rust does not guarantee across compiler versions.
- sea-orm runs on sqlx, which caches 100 prepared statements per connection, keyed by text. Every call site adds its own text, and every route that reaches it another.
