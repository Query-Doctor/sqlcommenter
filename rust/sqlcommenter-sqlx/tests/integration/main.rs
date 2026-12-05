//! Runs app functions from two files against a real Postgres with pg_stat_statements, then
//! reads back the statement texts Postgres recorded.
//!
//! No lazy-loading test: sqlx is a driver with no relations, so every statement is one the app
//! wrote with `tag!`.
//!
//! Needs a database where `pg_stat_statements` is installed:
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
//!  cargo test --test integration -- --include-ignored`

mod orders;
mod users;

use std::collections::BTreeMap;

use sqlcommenter_test_support::{assert_tags, database_url, tags};
use sqlx::{Connection, PgConnection, PgPool};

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

    // Each statement decoded as Query Doctor reads it: function, then the exact call site.
    // `find_order_owner` prepares at line 27 and runs the statement at line 33; the text
    // Postgres holds is the one written at prepare time.
    let sites: BTreeMap<String, String> = recorded
        .iter()
        .map(|sql| {
            let tags = tags(sql);
            assert_eq!(tags["db_driver"], "sqlx", "{sql}");
            assert_eq!(sql.matches("/*").count(), 1, "exactly one comment: {sql}");
            (tags["func_name"].clone(), tags["file"].clone())
        })
        .collect();
    assert_eq!(
        sites,
        BTreeMap::from(
            [
                ("OrderRepo::total_for", "tests/integration/orders.rs:19:24"),
                (
                    "count_users_in_background",
                    "tests/integration/users.rs:28:24"
                ),
                ("find_order_owner", "tests/integration/orders.rs:27:21"),
                ("list_orders", "tests/integration/orders.rs:9:20"),
                ("load_user", "tests/integration/users.rs:9:20"),
                ("rename_user", "tests/integration/users.rs:18:18"),
            ]
            .map(|(f, s)| (f.to_owned(), s.to_owned()))
        ),
        "recorded: {recorded:#?}"
    );
    assert_eq!(recorded.len(), sites.len(), "{recorded:#?}");

    // Sent as `…/*…*/;` from a spawned task: the comment went before the `;`, which
    // Postgres drops.
    assert!(
        recorded.contains(
            &"select count(*) from users where name is not null/*db_driver='sqlx',file='tests%2Fintegration%2Fusers.rs%3A28%3A24',func_name='count_users_in_background'*/"
                .to_owned()
        ),
        "{recorded:#?}"
    );

    let untouched: Vec<String> = sqlx::query_scalar(
        "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
         where d.datname = current_database() and query like '%answer%'
           and query not like '%pg_stat_statements%'",
    )
    .fetch_all(&mut reader)
    .await?;
    assert_eq!(untouched, ["select $1 as answer /*app='acme'*/"]);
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
    assert!(sql.starts_with("select 1 as one/*"), "{sql}");
    assert_tags(
        sql,
        &[
            ("db_driver", "sqlx"),
            ("file", "tests/integration/main.rs:118:21"),
            (
                "func_name",
                "a_statement_prepared_through_tag_carries_the_comment",
            ),
        ],
    );
    Ok(())
}
