# sqlcommenter-actix-web

Adds `method` and `route` to the comment every Rust SQLCommenter integration appends (`sqlcommenter-sqlx`, `-tokio-postgres`, `-diesel`, `-sea-orm`), for statements sent while an actix-web handler runs:

```
/*db_driver='diesel',file='src%2Fusers.rs%3A9%3A5',func_name='load_user',method='GET',route='%2Fusers%2F%7Bid%7D'*/
```

## Install

```toml
sqlcommenter-actix-web = { path = "rust/sqlcommenter-actix-web" }
```

## Usage

```rust
use sqlcommenter_actix_web::SqlCommenter;

App::new()
    .wrap(SqlCommenter)
    .route("/users/{id}", web::get().to(show_user))
```

`route` is `match_pattern()` (the full pattern under `web::scope`), never the request path. `method` is sent when it is one of the nine standard HTTP methods.

## Blocking and spawned work

The request is held in a tokio task-local, which `web::block`, `spawn_blocking` and spawned tasks do not inherit. Their statements carry no `method` or `route` unless wrapped:

```rust
web::block(sqlcommenter_actix_web::carry_fn(move || { /* diesel query */ })).await?;
actix_web::rt::spawn(sqlcommenter_actix_web::carry(async move { /* … */ }));
```

## Known limits

- Make `.wrap(SqlCommenter)` the last `wrap` call. actix runs the last-wrapped middleware first, so middleware wrapped after it runs outside the request and its queries carry neither key.
- Wrapped around the app or a scope, the middleware runs before routing, where actix matches paths without guards. Two resources with overlapping paths that only a guard tells apart both report the pattern registered first; wrap each of those resources instead. A request whose guard turns it away reaches the default service with the pattern its path matched.
- A resource with several patterns (`web::resource(["/a/{x}", "/b/{x}"])`) reports its first, whichever one matched, because that is what actix's `match_pattern` returns.
- A request whose path matched no resource sends `method` alone, never its path.
- Each route a call site is reached from is a separate statement text, so drivers that cache prepared statements by text hold one per route.
