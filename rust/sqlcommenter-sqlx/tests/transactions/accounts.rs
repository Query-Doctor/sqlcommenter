//! App code that writes in transactions: sqlx's callback form, begin and commit by hand, and a
//! savepoint. Each call site sends its own SQL, so pg_stat_statements keeps one entry for each.

use sqlcommenter_sqlx::tag;
use sqlx::{Connection, PgConnection, PgPool};

/// The callback form: sqlx begins, runs the closure, and commits.
pub async fn deposit(conn: &mut PgConnection, id: i32, amount: i32) -> sqlx::Result<()> {
    conn.transaction(|tx| {
        Box::pin(async move {
            sqlx::query("update accounts set balance = balance + $2 where id = $1")
                .bind(id)
                .bind(amount)
                .execute(tag!(&mut **tx))
                .await?;
            Ok(())
        })
    })
    .await
}

/// Begin and commit by hand, with a read after an await inside the transaction.
pub async fn withdraw(pool: &PgPool, id: i32, amount: i32) -> sqlx::Result<i32> {
    let mut tx = pool.begin().await?;
    sqlx::query("update accounts set balance = balance - $2 where id = $1")
        .bind(id)
        .bind(amount)
        .execute(tag!(&mut *tx))
        .await?;
    tokio::task::yield_now().await;
    let balance = sqlx::query_scalar("select balance from accounts where id = $1")
        .bind(id)
        .fetch_one(tag!(&mut *tx))
        .await?;
    tx.commit().await?;
    Ok(balance)
}

/// A savepoint inside a transaction: `tx.begin()` on an open transaction.
pub async fn transfer(pool: &PgPool, from: i32, to: i32, amount: i32) -> sqlx::Result<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("insert into transfers (from_id, to_id, amount) values ($1, $2, $3)")
        .bind(from)
        .bind(to)
        .bind(amount)
        .execute(tag!(&mut *tx))
        .await?;
    let mut savepoint = tx.begin().await?;
    sqlx::query("update accounts set balance = balance + $3 where id in ($1, $2)")
        .bind(from)
        .bind(to)
        .bind(0)
        .execute(tag!(&mut *savepoint))
        .await?;
    savepoint.commit().await?;
    tx.commit().await
}
