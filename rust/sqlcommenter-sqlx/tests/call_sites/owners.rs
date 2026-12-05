//! App code: two call sites that send the same SQL.

use sqlcommenter_sqlx::tag;
use sqlx::PgPool;

pub async fn owner_name(pool: &PgPool, id: i32) -> sqlx::Result<String> {
    sqlx::query_scalar("select name from owners where id = $1")
        .bind(id)
        .fetch_one(tag!(pool))
        .await
}

pub async fn invoice_owner_name(pool: &PgPool, id: i32) -> sqlx::Result<String> {
    sqlx::query_scalar("select name from owners where id = $1")
        .bind(id)
        .fetch_one(tag!(pool))
        .await
}
