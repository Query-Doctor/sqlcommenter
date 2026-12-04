//! App code that queries users: a plain client, a pooled transaction, a spawned task.

use sqlcommenter_tokio_postgres::sql;
use tokio_postgres::{Client, Error};

pub async fn load_user(client: &Client, id: i32) -> Result<String, Error> {
    let row = client
        .query_one(sql!("select name from users where id = $1"), &[&id])
        .await?;
    Ok(row.get(0))
}

pub async fn rename_user(
    pool: &deadpool_postgres::Pool,
    id: i32,
    name: &str,
) -> Result<u64, Error> {
    let mut client = pool.get().await.expect("pooled connection");
    let tx = client.transaction().await?;
    let updated = tx
        .execute(
            sql!("update users set name = $2 where id = $1"),
            &[&id, &name],
        )
        .await?;
    tx.commit().await?;
    Ok(updated)
}

/// Runs its query from a spawned task, inside an `async move` block, and ends it with `;`.
pub async fn count_users_in_background(pool: &deadpool_postgres::Pool) -> Result<i64, Error> {
    let pool = pool.clone();
    tokio::spawn(async move {
        let client = pool.get().await.expect("pooled connection");
        let row = client
            .query_one(
                sql!("select count(*) from users where name is not null;"),
                &[],
            )
            .await?;
        Ok(row.get(0))
    })
    .await
    .expect("task panicked")
}
