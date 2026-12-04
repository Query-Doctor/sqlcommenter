//! Runs app functions from two files against a real Postgres with pg_stat_statements, then
//! reads back the statement texts Postgres recorded.
//!
//! Needs a database where `pg_stat_statements` is installed:
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:49792/pilot_rust \
//!  cargo test --test integration -- --ignored`

mod orders;
mod users;

use std::collections::BTreeMap;

use sqlx::{Connection, PgConnection, PgPool};

fn database_url() -> String {
    std::env::var("SQLCOMMENTER_TEST_DATABASE_URL")
        .expect("set SQLCOMMENTER_TEST_DATABASE_URL to a database with pg_stat_statements")
}

fn tag_value<'a>(sql: &'a str, key: &str) -> Option<&'a str> {
    let start = sql.find(&format!("{key}='"))? + key.len() + 2;
    let len = sql[start..].find('\'')?;
    Some(&sql[start..start + len])
}

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn postgres_records_each_statement_with_its_caller() -> sqlx::Result<()> {
    let pool = PgPool::connect(&database_url()).await?;
    sqlx::raw_sql(
        "drop table if exists orders, users;
         create table users (id int primary key, name text);
         create table orders (id int primary key, user_id int not null, total int not null);
         insert into users values (1, 'ada'), (2, 'grace');
         insert into orders values (10, 1, 5), (11, 1, 7), (12, 2, 3);",
    )
    .execute(&pool)
    .await?;
    sqlx::query(
        "select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()))",
    )
    .execute(&pool)
    .await?;

    assert_eq!(users::load_user(&pool, 1).await?, "ada");
    users::rename_user(&pool, 2, "hopper").await?;
    assert_eq!(users::count_users_in_background(&pool).await?, 2);
    let mut conn = PgConnection::connect(&database_url()).await?;
    assert_eq!(orders::list_orders(&mut conn, 1).await?, vec![10, 11]);
    assert_eq!(orders::OrderRepo.total_for(&pool, 1).await?, Some(12));
    assert_eq!(orders::find_order_owner(&mut conn, 12).await?, Some(2));
    assert_eq!(orders::answer_with_own_comment(&pool).await?, 42);
    conn.close().await?;
    pool.close().await;

    // A fresh connection, so the statements above are all finished and recorded.
    let mut reader = PgConnection::connect(&database_url()).await?;
    let recorded: Vec<String> = sqlx::query_scalar(
        "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
         where d.datname = current_database() and query like '%func_name%'
           and query not like '%pg_stat_statements%'",
    )
    .fetch_all(&mut reader)
    .await?;

    let by_func: BTreeMap<&str, &str> = recorded
        .iter()
        .map(|sql| {
            (
                tag_value(sql, "func_name").expect("func_name"),
                sql.as_str(),
            )
        })
        .collect();
    assert_eq!(
        by_func.keys().copied().collect::<Vec<_>>(),
        [
            "OrderRepo%3A%3Atotal_for",
            "count_users_in_background",
            "find_order_owner",
            "list_orders",
            "load_user",
            "rename_user",
        ],
        "recorded: {recorded:#?}"
    );
    for (func, sql) in &by_func {
        let file = tag_value(sql, "file").expect("file");
        let expected = if func.contains("user") {
            "users.rs"
        } else {
            "orders.rs"
        };
        assert!(
            file.starts_with(&format!("tests%2Fintegration%2F{expected}%3A")),
            "{func}: {sql}"
        );
        assert_eq!(sql.matches("/*").count(), 1, "exactly one comment: {sql}");
        assert!(sql.contains("db_driver='sqlx'"), "{sql}");
    }

    let untouched: Vec<String> = sqlx::query_scalar(
        "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
         where d.datname = current_database() and query like '%answer%'",
    )
    .fetch_all(&mut reader)
    .await?;
    assert!(
        untouched.iter().any(|q| q.ends_with("/*app='acme'*/"))
            && untouched.iter().all(|q| !q.contains("func_name")),
        "{untouched:#?}"
    );
    Ok(())
}

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn a_statement_prepared_through_tag_carries_the_comment() -> sqlx::Result<()> {
    use sqlcommenter_sqlx::tag;
    use sqlx::{Executor, SqlSafeStr, Statement};
    let mut conn = PgConnection::connect(&database_url()).await?;
    let statement = tag!(&mut conn)
        .prepare("select 1 as one;".into_sql_str())
        .await?;
    let sql = statement.sql().as_str();
    assert!(
        sql.starts_with("select 1 as one/*db_driver='sqlx',file='tests%2Fintegration%2Fmain.rs%3A"),
        "{sql}"
    );
    assert!(
        sql.ends_with("func_name='a_statement_prepared_through_tag_carries_the_comment'*/;"),
        "{sql}"
    );
    Ok(())
}
