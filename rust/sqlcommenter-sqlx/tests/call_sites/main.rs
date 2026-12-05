//! Two call sites send the same SQL over one pooled connection. What the connection sent is
//! read from `pg_stat_activity.query`, which holds the last text each backend received, on a
//! second connection; what sqlx's statement cache holds is read from `pg_prepared_statements`.
//!
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
//!  cargo test --test call_sites -- --include-ignored`

mod owners;

use sqlcommenter_test_support::{assert_tags, database_url};
use sqlx::postgres::PgPoolOptions;
use sqlx::{Connection, PgConnection, PgPool};

/// Tests reset pg_stat_statements for the whole database, so they take turns.
static DATABASE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn setup(pool: &PgPool) -> sqlx::Result<()> {
    sqlx::raw_sql(
        "create table if not exists owners (id int primary key, name text not null);
         insert into owners values (1, 'ada') on conflict do nothing;
         select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()));",
    )
    .execute(pool)
    .await?;
    Ok(())
}

async fn backend_pid<'c>(conn: impl sqlx::PgExecutor<'c>) -> sqlx::Result<i32> {
    sqlx::query_scalar("select pg_backend_pid()")
        .fetch_one(conn)
        .await
}

/// The last statement text backend `pid` received.
async fn sent(reader: &mut PgConnection, pid: i32) -> sqlx::Result<String> {
    sqlx::query_scalar("select query from pg_stat_activity where pid = $1")
        .bind(pid)
        .fetch_one(reader)
        .await
}

#[track_caller]
fn assert_site(sql: &str, file: &str, func: &str) {
    assert_tags(
        sql,
        &[("db_driver", "sqlx"), ("file", file), ("func_name", func)],
    );
}

const OWNER_NAME: &str = "tests/call_sites/owners.rs:11:20";
const INVOICE_OWNER_NAME: &str = "tests/call_sites/owners.rs:18:20";

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn two_call_sites_on_one_pooled_connection_each_send_their_own_text() -> sqlx::Result<()> {
    let _turn = DATABASE.lock().await;
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect(&database_url())
        .await?;
    setup(&pool).await?;
    let mut reader = PgConnection::connect(&database_url()).await?;
    let pid = backend_pid(&pool).await?;

    assert_eq!(owners::owner_name(&pool, 1).await?, "ada");
    let first = sent(&mut reader, pid).await?;
    assert_eq!(owners::invoice_owner_name(&pool, 1).await?, "ada");
    let second = sent(&mut reader, pid).await?;
    assert_eq!(owners::owner_name(&pool, 1).await?, "ada");
    let third = sent(&mut reader, pid).await?;
    assert_eq!(
        backend_pid(&pool).await?,
        pid,
        "the pool reused its one connection"
    );

    for text in [&first, &second, &third] {
        assert!(
            text.starts_with("select name from owners where id = $1/*"),
            "{text}"
        );
    }
    assert_site(&first, OWNER_NAME, "owner_name");
    assert_site(&second, INVOICE_OWNER_NAME, "invoice_owner_name");
    assert_eq!(third, first);

    // sqlx caches prepared statements by text, so each call site has its own, and the third
    // call reused the first's.
    let cached: Vec<String> = sqlx::query_scalar(
        "select statement from pg_prepared_statements
         where statement like 'select name from owners%' order by statement",
    )
    .fetch_all(&pool)
    .await?;
    assert_eq!(cached.len(), 2, "{cached:#?}");
    assert_site(&cached[0], OWNER_NAME, "owner_name");
    assert_site(&cached[1], INVOICE_OWNER_NAME, "invoice_owner_name");

    // pg_stat_statements keeps only the first text it records for a statement (SPEC.md
    // section 3), and the comment is not part of what makes two statements the same. Both
    // call sites' executions land in the first one's entry.
    let stats: Vec<(String, i64)> = sqlx::query_as(
        "select query, calls from pg_stat_statements s join pg_database d on d.oid = s.dbid
         where d.datname = current_database() and query like 'select name from owners%'",
    )
    .fetch_all(&mut reader)
    .await?;
    assert_eq!(stats, [(first, 3)]);
    Ok(())
}

/// sqlx runs a prepared statement by its text, so the text names the call site that runs it,
/// and the request it runs in, not the ones that prepared it.
#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn a_statement_prepared_in_one_function_names_the_function_that_runs_it() -> sqlx::Result<()>
{
    let _turn = DATABASE.lock().await;
    let mut conn = PgConnection::connect(&database_url()).await?;
    sqlx::raw_sql(
        "create table if not exists owners (id int primary key, name text not null);
         insert into owners values (1, 'ada') on conflict do nothing;",
    )
    .execute(&mut conn)
    .await?;
    let mut reader = PgConnection::connect(&database_url()).await?;
    let pid = backend_pid(&mut conn).await?;

    let statement = owners::prepare_owner_lookup(&mut conn).await?;
    assert_eq!(
        owners::run_owner_lookup(&mut conn, &statement, "ada").await?,
        1
    );
    let outside = sent(&mut reader, pid).await?;
    let request = sqlcommenter_axum::RequestKeys::new("GET", Some("/owners/{name}"));
    let in_request = request
        .scope(owners::run_owner_lookup(&mut conn, &statement, "ada"))
        .await?;
    assert_eq!(in_request, 1);
    let inside = sent(&mut reader, pid).await?;

    for text in [&outside, &inside] {
        assert!(
            text.starts_with("select id from owners where name = $1/*"),
            "{text}"
        );
    }
    assert_site(&outside, RUN_OWNER_LOOKUP, "run_owner_lookup");
    assert_tags(
        &inside,
        &[
            ("db_driver", "sqlx"),
            ("file", RUN_OWNER_LOOKUP),
            ("func_name", "run_owner_lookup"),
            ("method", "GET"),
            ("route", "/owners/{name}"),
        ],
    );
    Ok(())
}

const RUN_OWNER_LOOKUP: &str = "tests/call_sites/owners.rs:36:20";
