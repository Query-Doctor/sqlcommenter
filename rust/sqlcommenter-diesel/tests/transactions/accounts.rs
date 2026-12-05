//! App code that writes in diesel transactions, on a blocking connection and on diesel-async,
//! each with a nested transaction, which diesel sends as a savepoint. Each call site sends
//! its own SQL, so pg_stat_statements keeps one entry for each.

use diesel::prelude::{Connection, ExpressionMethods, PgConnection, QueryDsl, QueryResult};
use diesel_async::{AsyncConnection, AsyncPgConnection};
use sqlcommenter_diesel::tag;

use crate::schema::{accounts, transfers};

/// The callback form, with a nested transaction inside it.
pub fn transfer(conn: &mut PgConnection, from: i32, to: i32, amount: i32) -> QueryResult<()> {
    use diesel::RunQueryDsl;
    conn.transaction(|conn| {
        tag!(diesel::insert_into(transfers::table).values((
            transfers::from_id.eq(from),
            transfers::to_id.eq(to),
            transfers::amount.eq(amount),
        )))
        .execute(conn)?;
        conn.transaction(|conn| {
            tag!(
                diesel::update(accounts::table.find(to))
                    .set(accounts::balance.eq(accounts::balance + amount))
            )
            .execute(conn)
        })?;
        Ok(())
    })
}

/// The same on diesel-async, with a read after an await inside the transaction.
pub async fn transfer_async(
    conn: &mut AsyncPgConnection,
    from: i32,
    to: i32,
    amount: i32,
) -> QueryResult<i32> {
    use diesel_async::RunQueryDsl;
    conn.transaction(async |conn| {
        tag!(
            diesel::update(accounts::table.find(from))
                .set(accounts::balance.eq(accounts::balance - amount))
        )
        .execute(conn)
        .await?;
        conn.transaction(async |conn| {
            tag!(diesel::delete(
                transfers::table.filter(transfers::to_id.eq(to))
            ))
            .execute(conn)
            .await
        })
        .await?;
        tokio::task::yield_now().await;
        tag!(accounts::table.find(from).select(accounts::balance))
            .first(conn)
            .await
    })
    .await
}
