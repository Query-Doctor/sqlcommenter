//! Statements sent inside sqlx transactions and savepoints carry the call site that sent them,
//! read back from pg_stat_statements; the `BEGIN`, `SAVEPOINT` and `COMMIT` sqlx sends itself
//! carry no comment at all, so no library path can appear in `file`.
//!
//! sqlx sends each statement as it runs, so no write waits for the commit to be sent.
//!
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
//!  cargo test --test transactions -- --include-ignored`

mod accounts;

use sqlcommenter_test_support::{assert_tags, database_url, tags};
use sqlx::{Connection, PgConnection, PgPool};

/// Tests reset pg_stat_statements for the whole database, so they take turns.
static DATABASE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn setup() -> sqlx::Result<PgPool> {
    let pool = PgPool::connect(&database_url()).await?;
    sqlx::raw_sql(
        "drop table if exists accounts, transfers;
         create table accounts (id int primary key, balance int not null);
         create table transfers (from_id int not null, to_id int not null, amount int not null);
         insert into accounts values (1, 100), (2, 50);
         select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()));",
    )
    .execute(&pool)
    .await?;
    Ok(pool)
}

/// Every statement recorded since the reset, read on a fresh connection once `pool` is
/// closed, so all of them are finished.
async fn recorded(pool: PgPool) -> sqlx::Result<Vec<String>> {
    pool.close().await;
    let mut reader = PgConnection::connect(&database_url()).await?;
    sqlx::query_scalar(
        "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
         where d.datname = current_database() and query not like '%pg_stat_statements%'
         order by query",
    )
    .fetch_all(&mut reader)
    .await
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

#[track_caller]
fn assert_site(sql: &str, file: &str, func: &str) {
    assert_tags(
        sql,
        &[("db_driver", "sqlx"), ("file", file), ("func_name", func)],
    );
}

/// What sqlx sends to open, nest and close a transaction is untagged: no app frame sent it.
#[track_caller]
fn assert_untagged(recorded: &[String], statements: &[&str]) {
    for statement in statements {
        let sql = one(recorded, statement);
        assert_eq!(sql, *statement, "{recorded:#?}");
        assert!(tags(sql).is_empty(), "{sql}");
    }
}

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn a_statement_in_the_transaction_callback_names_its_call_site() -> sqlx::Result<()> {
    let _turn = DATABASE.lock().await;
    let pool = setup().await?;
    let mut conn = pool.acquire().await?;
    accounts::deposit(&mut conn, 1, 10).await?;
    drop(conn);

    let recorded = recorded(pool).await?;
    assert_site(
        one(&recorded, "update accounts set balance = balance + $2"),
        "tests/transactions/accounts.rs:14:26",
        "deposit",
    );
    assert_untagged(&recorded, &["BEGIN", "COMMIT"]);
    Ok(())
}

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn statements_between_begin_and_commit_name_their_call_sites() -> sqlx::Result<()> {
    let _turn = DATABASE.lock().await;
    let pool = setup().await?;
    assert_eq!(accounts::withdraw(&pool, 1, 30).await?, 70);

    let recorded = recorded(pool).await?;
    assert_site(
        one(&recorded, "update accounts set balance = balance - $2"),
        "tests/transactions/accounts.rs:28:18",
        "withdraw",
    );
    // Sent after an await inside the transaction.
    assert_site(
        one(&recorded, "select balance from accounts"),
        "tests/transactions/accounts.rs:33:20",
        "withdraw",
    );
    assert_untagged(&recorded, &["BEGIN", "COMMIT"]);
    Ok(())
}

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn a_statement_in_a_savepoint_names_its_call_site() -> sqlx::Result<()> {
    let _turn = DATABASE.lock().await;
    let pool = setup().await?;
    accounts::transfer(&pool, 1, 2, 5).await?;

    let recorded = recorded(pool).await?;
    assert_site(
        one(&recorded, "insert into transfers"),
        "tests/transactions/accounts.rs:46:18",
        "transfer",
    );
    assert_site(
        one(&recorded, "update accounts set balance = balance + $3"),
        "tests/transactions/accounts.rs:53:18",
        "transfer",
    );
    assert_untagged(
        &recorded,
        &[
            "BEGIN",
            // pg_stat_statements replaces the savepoint's name with `$1`.
            "SAVEPOINT $1",
            "RELEASE SAVEPOINT $1",
            "COMMIT",
        ],
    );
    Ok(())
}
