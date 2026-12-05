//! App code: two call sites that send the same SQL, and a statement prepared in one function
//! and run in another.

use sqlcommenter_sqlx::tag;
use sqlx::postgres::PgStatement;
use sqlx::{Executor, PgConnection, PgPool, SqlSafeStr, Statement};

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

pub async fn prepare_owner_lookup(conn: &mut PgConnection) -> sqlx::Result<PgStatement> {
    tag!(&mut *conn)
        .prepare("select id from owners where name = $1".into_sql_str())
        .await
}

pub async fn run_owner_lookup(
    conn: &mut PgConnection,
    statement: &PgStatement,
    name: &str,
) -> sqlx::Result<i32> {
    statement
        .query_scalar()
        .bind(name)
        .fetch_one(tag!(&mut *conn))
        .await
}
