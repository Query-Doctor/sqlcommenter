//! Two call sites send the same SQL over one pooled connection. What the connection sent is
//! read from `pg_stat_activity.query`, which holds the last text each backend received, on a
//! second connection; what deadpool's statement cache holds is read from
//! `pg_prepared_statements`.
//!
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
//!  cargo test --test call_sites -- --include-ignored`

mod owners;

use sqlcommenter_test_support::{assert_tags, database_url};
use tokio_postgres::{Client, Error, GenericClient, NoTls};

/// Tests reset pg_stat_statements for the whole database, so they take turns.
static DATABASE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn connect() -> Result<Client, Error> {
    let (client, connection) = tokio_postgres::connect(&database_url(), NoTls).await?;
    tokio::spawn(connection);
    Ok(client)
}

fn pool() -> deadpool_postgres::Pool {
    let manager = deadpool_postgres::Manager::from_config(
        database_url().parse().expect("a postgres:// URL"),
        NoTls,
        deadpool_postgres::ManagerConfig {
            recycling_method: deadpool_postgres::RecyclingMethod::Fast,
        },
    );
    deadpool_postgres::Pool::builder(manager)
        .max_size(1)
        .build()
        .expect("deadpool")
}

async fn setup(client: &impl GenericClient) -> Result<(), Error> {
    client
        .batch_execute(
            "create table if not exists owners (id int primary key, name text not null);
             insert into owners values (1, 'ada') on conflict do nothing;
             select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()));",
        )
        .await
}

async fn backend_pid(client: &impl GenericClient) -> Result<i32, Error> {
    Ok(client
        .query_one("select pg_backend_pid()", &[])
        .await?
        .get(0))
}

/// The last statement text backend `pid` received.
async fn sent(reader: &Client, pid: i32) -> Result<String, Error> {
    Ok(reader
        .query_one("select query from pg_stat_activity where pid = $1", &[&pid])
        .await?
        .get(0))
}

#[track_caller]
fn assert_site(sql: &str, file: &str, func: &str) {
    assert_tags(
        sql,
        &[
            ("db_driver", "tokio-postgres"),
            ("file", file),
            ("func_name", func),
        ],
    );
}

const OWNER_NAME: &str = "tests/call_sites/owners.rs:12:25";
const INVOICE_OWNER_NAME: &str = "tests/call_sites/owners.rs:20:25";

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn two_call_sites_on_one_pooled_connection_each_send_their_own_text() -> Result<(), Error> {
    let _turn = DATABASE.lock().await;
    let pool = pool();
    let pid = {
        let client = pool.get().await.expect("pooled connection");
        setup(&**client).await?;
        backend_pid(&**client).await?
    };
    let reader = connect().await?;

    assert_eq!(owners::owner_name(&pool, 1).await?, "ada");
    let first = sent(&reader, pid).await?;
    assert_eq!(owners::invoice_owner_name(&pool, 1).await?, "ada");
    let second = sent(&reader, pid).await?;
    assert_eq!(owners::owner_name(&pool, 1).await?, "ada");
    let third = sent(&reader, pid).await?;
    let client = pool.get().await.expect("pooled connection");
    assert_eq!(
        backend_pid(&**client).await?,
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

    // `prepare_cached` keys by text, so each call site has its own statement, and the third
    // call reused the first's.
    assert_eq!(client.statement_cache.size(), 2);
    let cached: Vec<String> = client
        .query(
            "select statement from pg_prepared_statements
             where statement like 'select name from owners%' order by statement",
            &[],
        )
        .await?
        .iter()
        .map(|row| row.get(0))
        .collect();
    assert_eq!(cached.len(), 2, "{cached:#?}");
    assert_site(&cached[0], OWNER_NAME, "owner_name");
    assert_site(&cached[1], INVOICE_OWNER_NAME, "invoice_owner_name");

    // pg_stat_statements keeps only the first text it records for a statement (SPEC.md
    // section 3), and the comment is not part of what makes two statements the same. Both
    // call sites' executions land in the first one's entry.
    let stats: Vec<(String, i64)> = reader
        .query(
            "select query, calls from pg_stat_statements s join pg_database d on d.oid = s.dbid
             where d.datname = current_database() and query like 'select name from owners%'",
            &[],
        )
        .await?
        .iter()
        .map(|row| (row.get(0), row.get(1)))
        .collect();
    assert_eq!(stats, [(first, 3)]);
    Ok(())
}

/// A limit, pinned: a `Statement` keeps the text it was prepared with. Running it sends no
/// text, so the function that runs it cannot change what Postgres sees. The README lists it
/// under Known limits.
#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn a_statement_prepared_in_one_function_names_that_function() -> Result<(), Error> {
    let _turn = DATABASE.lock().await;
    let client = connect().await?;
    setup(&client).await?;
    let reader = connect().await?;
    let pid = backend_pid(&client).await?;

    let statement = owners::prepare_owner_lookup(&client).await?;
    assert_eq!(
        owners::run_owner_lookup(&client, &statement, "ada").await?,
        1
    );
    let text = sent(&reader, pid).await?;
    assert!(
        text.starts_with("select id from owners where name = $1/*"),
        "{text}"
    );
    assert_site(
        &text,
        "tests/call_sites/owners.rs:27:18",
        "prepare_owner_lookup",
    );
    Ok(())
}
