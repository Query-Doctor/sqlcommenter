//! App code that queries orders: a plain connection, a method, and a prepared statement.

use sqlcommenter_sqlx::tag;
use sqlx::{Executor, PgConnection, PgPool, SqlSafeStr, Statement};

pub async fn list_orders(conn: &mut PgConnection, user_id: i32) -> sqlx::Result<Vec<i32>> {
    sqlx::query_scalar("select id from orders where user_id = $1 order by id")
        .bind(user_id)
        .fetch_all(tag!(&mut *conn))
        .await
}

pub struct OrderRepo;

impl OrderRepo {
    pub async fn total_for(&self, pool: &PgPool, user_id: i32) -> sqlx::Result<Option<i64>> {
        sqlx::query_scalar("select sum(total)::bigint from orders where user_id = $1")
            .bind(user_id)
            .fetch_one(tag!(pool))
            .await
    }
}

/// Prepares through `tag!`, then runs the statement through `tag!` again: it runs with the
/// second call's comment, in place of the first.
pub async fn find_order_owner(conn: &mut PgConnection, id: i32) -> sqlx::Result<Option<i32>> {
    let statement = tag!(&mut *conn)
        .prepare("select user_id from orders where id = $1".into_sql_str())
        .await?;
    let owner = statement
        .query_scalar()
        .bind(id)
        .fetch_optional(tag!(&mut *conn))
        .await?;
    Ok(owner)
}

/// Already ends with a comment, so `tag!` must leave it alone.
pub async fn answer_with_own_comment(pool: &PgPool) -> sqlx::Result<i32> {
    sqlx::query_scalar("select 42 as answer /*app='acme'*/")
        .fetch_one(tag!(pool))
        .await
}
