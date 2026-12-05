//! App code: one call site that handlers on several routes, and code outside any request,
//! all reach.

use sqlcommenter_sqlx::tag;
use sqlx::PgPool;

pub async fn load_user(pool: &PgPool, id: i32) -> sqlx::Result<String> {
    sqlx::query_scalar("select name from routed_users where id = $1")
        .bind(id)
        .fetch_one(tag!(pool))
        .await
}

/// A second call site, for a second route in the concurrent-request tests.
pub async fn shout_user(pool: &PgPool, id: i32) -> sqlx::Result<String> {
    sqlx::query_scalar("select upper(name) from routed_users where id = $1")
        .bind(id)
        .fetch_one(tag!(pool))
        .await
}
