# sqlcommenter-axum

Adds `method` and `route` to the comment every Rust SQLCommenter integration appends (`sqlcommenter-sqlx`, `-tokio-postgres`, `-diesel`, `-sea-orm`), for statements sent while an axum handler runs:

```
/*db_driver='sqlx',file='src%2Fusers.rs%3A9%3A20',func_name='load_user',method='GET',route='%2Fusers%2F%7Bid%7D'*/
```

## Install

```toml
sqlcommenter-axum = { path = "rust/sqlcommenter-axum" }
```

## Usage

```rust
use sqlcommenter_axum::SqlCommenterLayer;

let app = Router::new()
    .route("/users/{id}", get(show_user))
    .layer(SqlCommenterLayer);
```

`route` is the pattern from axum's `MatchedPath` (the full pattern under `nest`), never the request path. `method` is sent when it is one of the nine standard HTTP methods.

## Spawned work

The request is held in a tokio task-local, which `tokio::spawn` and `spawn_blocking` do not inherit. Their statements carry no `method` or `route` unless wrapped:

```rust
tokio::spawn(sqlcommenter_axum::carry(async move { /* … */ }));
tokio::task::spawn_blocking(sqlcommenter_axum::carry_fn(move || { /* … */ }));
```

## Known limits

- Add it with `Router::layer`, after the routes and the other layers. A layer wrapped around the whole router runs before routing, sees no `MatchedPath`, and sends `method` alone. A layer added after it runs outside the request, so its queries carry neither key.
- A request no route matches reaches the fallback with `method` alone, never its path.
- A router passed to `nest_service` or `fallback_service` matches its routes after the outer layer has run, so its handlers send `method` alone. Add `SqlCommenterLayer` to that router as well. Under `nest`, `route` is the full pattern wherever the layer is.
- Each route a call site is reached from is a separate statement text, so drivers that cache prepared statements by text hold one per route.
