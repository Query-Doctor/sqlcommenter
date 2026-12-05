//! App code: two call sites that send the same SQL through a pool, and a statement prepared in
//! one function and run in another.

use deadpool_postgres::Pool;
use sqlcommenter_tokio_postgres::sql;
use tokio_postgres::{Client, Error, Statement};

/// deadpool caches the prepared statement by its text, which carries this call site.
pub async fn owner_name(pool: &Pool, id: i32) -> Result<String, Error> {
    let client = pool.get().await.expect("pooled connection");
    let statement = client
        .prepare_cached(sql!("select name from owners where id = $1"))
        .await?;
    Ok(client.query_one(&statement, &[&id]).await?.get(0))
}

pub async fn invoice_owner_name(pool: &Pool, id: i32) -> Result<String, Error> {
    let client = pool.get().await.expect("pooled connection");
    let statement = client
        .prepare_cached(sql!("select name from owners where id = $1"))
        .await?;
    Ok(client.query_one(&statement, &[&id]).await?.get(0))
}

pub async fn prepare_owner_lookup(client: &Client) -> Result<Statement, Error> {
    client
        .prepare(sql!("select id from owners where name = $1"))
        .await
}

pub async fn run_owner_lookup(
    client: &Client,
    statement: &Statement,
    name: &str,
) -> Result<i32, Error> {
    Ok(client.query_one(statement, &[&name]).await?.get(0))
}
