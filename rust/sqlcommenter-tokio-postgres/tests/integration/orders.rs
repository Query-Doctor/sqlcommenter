//! App code that queries orders: any `GenericClient`, prepared statements, and a bb8 pool.

use sqlcommenter_tokio_postgres::sql;
use tokio_postgres::{Client, Error, GenericClient, NoTls};

pub async fn list_orders(client: &impl GenericClient, user_id: i32) -> Result<Vec<i32>, Error> {
    let rows = client
        .query(
            sql!("select id from orders where user_id = $1 order by id"),
            &[&user_id],
        )
        .await?;
    Ok(rows.iter().map(|row| row.get(0)).collect())
}

pub struct OrderRepo;

impl OrderRepo {
    /// deadpool caches the statement by its text, which already carries the comment.
    pub async fn total_for(
        &self,
        client: &deadpool_postgres::Client,
        user_id: i32,
    ) -> Result<Option<i64>, Error> {
        let statement = client
            .prepare_cached(sql!(
                "select sum(total)::bigint from orders where user_id = $1"
            ))
            .await?;
        let row = client.query_one(&statement, &[&user_id]).await?;
        Ok(row.get(0))
    }
}

/// The statement carries the comment from `prepare`; running it sends no SQL text.
pub async fn find_order_owner(client: &Client, id: i32) -> Result<Option<i32>, Error> {
    let statement = client
        .prepare(sql!("select user_id from orders where id = $1"))
        .await?;
    let row = client.query_opt(&statement, &[&id]).await?;
    Ok(row.map(|row| row.get(0)))
}

pub async fn count_large_orders(
    pool: &bb8::Pool<bb8_postgres::PostgresConnectionManager<NoTls>>,
    over: i32,
) -> Result<i64, Error> {
    let client = pool.get().await.expect("pooled connection");
    let row = client
        .query_one(
            sql!("select count(*) from orders where total > $1"),
            &[&over],
        )
        .await?;
    Ok(row.get(0))
}

/// Already ends with a comment, so `sql!` must leave it alone.
pub async fn answer_with_own_comment(client: &Client) -> Result<i32, Error> {
    let row = client
        .query_one(sql!("select 42 as answer /*app='acme'*/"), &[])
        .await?;
    Ok(row.get(0))
}
