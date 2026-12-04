//! App code that queries users, one executor kind per function.

use sqlcommenter_sqlx::tag;
use sqlx::PgPool;

pub async fn load_user(pool: &PgPool, id: i32) -> sqlx::Result<String> {
    sqlx::query_scalar("select name from users where id = $1")
        .bind(id)
        .fetch_one(tag!(pool))
        .await
}

pub async fn rename_user(pool: &PgPool, id: i32, name: &str) -> sqlx::Result<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("update users set name = $2 where id = $1")
        .bind(id)
        .bind(name)
        .execute(tag!(&mut *tx))
        .await?;
    tx.commit().await
}

/// Runs its query from a spawned task, inside an `async move` block, and ends it with `;`.
pub async fn count_users_in_background(pool: &PgPool) -> sqlx::Result<i64> {
    let pool = pool.clone();
    tokio::spawn(async move {
        sqlx::query_scalar("select count(*) from users where name is not null;")
            .fetch_one(tag!(&pool))
            .await
    })
    .await
    .expect("task panicked")
}
