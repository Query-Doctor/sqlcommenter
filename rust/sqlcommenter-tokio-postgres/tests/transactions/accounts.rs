//! App code that writes in transactions: begin and commit by hand, and a savepoint. Each call
//! site sends its own SQL, so pg_stat_statements keeps one entry for each.
//!
//! tokio-postgres has no callback form of a transaction.

use sqlcommenter_tokio_postgres::sql;
use tokio_postgres::{Client, Error};

/// Begin and commit by hand, with a read after an await inside the transaction.
pub async fn withdraw(client: &mut Client, id: i32, amount: i32) -> Result<i32, Error> {
    let tx = client.transaction().await?;
    tx.execute(
        sql!("update accounts set balance = balance - $2 where id = $1"),
        &[&id, &amount],
    )
    .await?;
    tokio::task::yield_now().await;
    let row = tx
        .query_one(sql!("select balance from accounts where id = $1"), &[&id])
        .await?;
    tx.commit().await?;
    Ok(row.get(0))
}

/// A savepoint inside a transaction: `transaction()` on an open transaction.
pub async fn transfer(client: &mut Client, from: i32, to: i32, amount: i32) -> Result<(), Error> {
    let mut tx = client.transaction().await?;
    tx.execute(
        sql!("insert into transfers (from_id, to_id, amount) values ($1, $2, $3)"),
        &[&from, &to, &amount],
    )
    .await?;
    let savepoint = tx.transaction().await?;
    savepoint
        .execute(
            sql!("update accounts set balance = balance + $2 where id = $1 and $2 >= 0"),
            &[&to, &amount],
        )
        .await?;
    savepoint.commit().await?;
    tx.commit().await
}
