//! Related rows loaded in a loop and with sea-orm's loaders name the line that loaded them,
//! read back from pg_stat_statements. Two call sites send the same SQL over one pooled
//! connection: what the connection sent is read from `pg_stat_activity.query`, which holds
//! the last text each backend received, on a second connection; what sqlx's statement cache
//! under sea-orm holds is read from `pg_prepared_statements`.
//!
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
//!  cargo test -p shop --test call_sites -- --include-ignored`

use std::future::Future;

use sea_orm::{
    ConnectOptions, ConnectionTrait, Database, DatabaseConnection, DbBackend, DbErr, Statement,
};
use shop::{reports, users};
use sqlcommenter_test_support::{assert_tags, database_url};

/// Tests reset pg_stat_statements for the whole database, so they take turns.
static DATABASE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// A pool of one connection, so every call reuses it.
async fn setup() -> Result<DatabaseConnection, DbErr> {
    let mut options = ConnectOptions::new(database_url());
    options.max_connections(1).min_connections(1);
    let db = Database::connect(options).await?;
    db.execute_unprepared(
        "drop table if exists orders, users;
         create table users (id serial primary key, name text not null);
         create table orders (id serial primary key, user_id int not null references users, total int not null);
         insert into users (id, name) values (1, 'ada'), (2, 'grace');
         insert into orders (id, user_id, total) values (1, 1, 5), (2, 1, 7), (3, 2, 3);",
    )
    .await?;
    Ok(db)
}

async fn strings(
    db: &impl ConnectionTrait,
    sql: &str,
    values: Vec<sea_orm::Value>,
) -> Result<Vec<String>, DbErr> {
    let rows = db
        .query_all_raw(Statement::from_sql_and_values(
            DbBackend::Postgres,
            sql,
            values,
        ))
        .await?;
    rows.iter().map(|row| row.try_get_by_index(0)).collect()
}

/// Runs `step` on fresh statistics and returns the texts Postgres recorded for it.
async fn recorded<T>(
    db: &DatabaseConnection,
    step: impl Future<Output = Result<T, DbErr>>,
) -> Result<(T, Vec<String>), DbErr> {
    db.execute_unprepared(
        "select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()))",
    )
    .await?;
    let out = step.await?;
    let texts = strings(
        db,
        "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
         where d.datname = current_database() and query like '%func_name%'
           and query not like '%pg_stat_statements%' order by query",
        vec![],
    )
    .await?;
    Ok((out, texts))
}

#[track_caller]
fn assert_site(sql: &str, file: &str, func: &str) {
    assert_tags(
        sql,
        &[
            ("db_driver", "sea-orm"),
            ("file", file),
            ("func_name", func),
        ],
    );
}

#[track_caller]
fn one<'a>(recorded: &'a [String], starts_with: &str) -> &'a str {
    let found: Vec<&String> = recorded
        .iter()
        .filter(|sql| sql.starts_with(starts_with))
        .collect();
    assert_eq!(found.len(), 1, "{starts_with}: {recorded:#?}");
    found[0]
}

const SELECT_ORDERS: &str =
    "SELECT \"orders\".\"id\", \"orders\".\"user_id\", \"orders\".\"total\" FROM \"orders\"";
const SELECT_USERS: &str = "SELECT \"users\".\"id\", \"users\".\"name\" FROM \"users\"";

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn related_rows_name_the_line_that_loaded_them() -> Result<(), DbErr> {
    let _turn = DATABASE.lock().await;
    let db = setup().await?;

    // The N+1 shape: one query per user, all from the line inside the loop.
    let (counts, texts) = recorded(&db, reports::order_counts(&db)).await?;
    assert_eq!(counts, [2, 1]);
    assert_eq!(texts.len(), 2, "{texts:#?}");
    assert_site(
        one(&texts, SELECT_ORDERS),
        "shop/src/reports.rs:20:58",
        "order_counts",
    );
    assert_site(
        one(&texts, SELECT_USERS),
        "shop/src/reports.rs:16:14",
        "order_counts",
    );

    let (counts, texts) = recorded(&db, reports::orders_per_user(&db)).await?;
    assert_eq!(counts, [2, 1]);
    assert_eq!(texts.len(), 2, "{texts:#?}");
    assert_site(
        one(&texts, SELECT_ORDERS),
        "shop/src/reports.rs:31:49",
        "orders_per_user",
    );

    let (owners, texts) = recorded(&db, reports::order_owners(&db)).await?;
    assert_eq!(owners, ["ada", "ada", "grace"]);
    assert_eq!(texts.len(), 2, "{texts:#?}");
    assert_site(
        one(&texts, SELECT_USERS),
        "shop/src/reports.rs:41:48",
        "order_owners",
    );
    Ok(())
}

async fn backend_pid(db: &impl ConnectionTrait) -> Result<i32, DbErr> {
    let row = db
        .query_one_raw(Statement::from_string(
            DbBackend::Postgres,
            "select pg_backend_pid()",
        ))
        .await?
        .expect("a row");
    row.try_get_by_index(0)
}

const FIND_USER: &str = "shop/src/users.rs:11:38";
const FIND_CUSTOMER: &str = "shop/src/reports.rs:47:38";

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn two_call_sites_on_one_pooled_connection_each_send_their_own_text() -> Result<(), DbErr> {
    let _turn = DATABASE.lock().await;
    let db = setup().await?;
    db.execute_unprepared(
        "select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()))",
    )
    .await?;
    let reader = Database::connect(database_url()).await?;
    let pid = backend_pid(&db).await?;
    // The last statement text the pooled connection's backend received.
    let sent = async || -> Result<String, DbErr> {
        Ok(strings(
            &reader,
            "select query from pg_stat_activity where pid = $1",
            vec![pid.into()],
        )
        .await?
        .remove(0))
    };

    assert!(users::find_user(&db, 1).await?.is_some());
    let first = sent().await?;
    assert!(reports::find_customer(&db, 1).await?.is_some());
    let second = sent().await?;
    assert!(users::find_user(&db, 1).await?.is_some());
    let third = sent().await?;
    assert_eq!(
        backend_pid(&db).await?,
        pid,
        "the pool reused its one connection"
    );

    let shape = format!("{SELECT_USERS} WHERE \"users\".\"id\" = $1 LIMIT $2/*");
    for text in [&first, &second, &third] {
        assert!(text.starts_with(&shape), "{text}");
    }
    assert_site(&first, FIND_USER, "find_user");
    assert_site(&second, FIND_CUSTOMER, "find_customer");
    assert_eq!(third, first);

    // sqlx caches prepared statements by text, so each call site has its own, and the third
    // call reused the first's.
    let mut cached = strings(
        &db,
        "select statement from pg_prepared_statements
         where statement like 'SELECT \"users\".%'",
        vec![],
    )
    .await?;
    cached.sort();
    assert_eq!(cached.len(), 2, "{cached:#?}");
    assert_site(&cached[0], FIND_CUSTOMER, "find_customer");
    assert_site(&cached[1], FIND_USER, "find_user");

    // pg_stat_statements keeps only the first text it records for a statement (SPEC.md
    // section 3), and the comment is not part of what makes two statements the same. Both
    // call sites' executions land in the first one's entry.
    let stats = reader
        .query_all_raw(Statement::from_string(
            DbBackend::Postgres,
            "select query, calls from pg_stat_statements s join pg_database d on d.oid = s.dbid
             where d.datname = current_database() and query like 'SELECT \"users\".%'",
        ))
        .await?
        .iter()
        .map(|row| Ok((row.try_get("", "query")?, row.try_get("", "calls")?)))
        .collect::<Result<Vec<(String, i64)>, DbErr>>()?;
    assert_eq!(stats, [(first, 3)]);
    Ok(())
}
