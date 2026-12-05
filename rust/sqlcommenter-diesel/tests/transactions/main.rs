//! Statements sent inside diesel transactions, and in a nested one that diesel sends as a
//! savepoint, carry the call site that sent them, read back from pg_stat_statements; the
//! `BEGIN`, `SAVEPOINT` and `COMMIT` diesel sends itself carry no comment at all, so no library
//! path can appear in `file`.
//!
//! diesel runs a transaction as a callback; it has no begin and commit for app code to call.
//! It sends each statement as it runs, so no write waits for the commit to be sent.
//!
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
//!  cargo test --test transactions -- --include-ignored`

mod accounts;

use diesel::prelude::*;
use diesel::sql_types::Text;
use diesel_async::{AsyncConnection, AsyncPgConnection};
use sqlcommenter_test_support::{assert_tags, database_url, tags};

pub mod schema {
    diesel::table! {
        accounts (id) {
            id -> Integer,
            balance -> Integer,
        }
    }

    diesel::table! {
        transfers (from_id, to_id) {
            from_id -> Integer,
            to_id -> Integer,
            amount -> Integer,
        }
    }
}

/// Tests reset pg_stat_statements for the whole database, so they take turns.
static DATABASE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn setup() -> PgConnection {
    let mut conn = PgConnection::establish(&database_url()).expect("connect");
    diesel::connection::SimpleConnection::batch_execute(
        &mut conn,
        "drop table if exists accounts, transfers;
         create table accounts (id int primary key, balance int not null);
         create table transfers (from_id int not null, to_id int not null, amount int not null,
                                 primary key (from_id, to_id));
         insert into accounts values (1, 100), (2, 50);
         select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()));",
    )
    .expect("set up");
    conn
}

#[derive(QueryableByName)]
struct Recorded {
    #[diesel(sql_type = Text)]
    query: String,
}

/// Every statement recorded since the reset, read on a fresh connection.
fn recorded() -> Vec<String> {
    let mut reader = PgConnection::establish(&database_url()).expect("connect");
    diesel::sql_query(
        "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
         where d.datname = current_database() and query not like '%pg_stat_statements%'
         order by query",
    )
    .load::<Recorded>(&mut reader)
    .expect("read pg_stat_statements")
    .into_iter()
    .map(|row| row.query)
    .collect()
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
        &[("db_driver", "diesel"), ("file", file), ("func_name", func)],
    );
}

/// What diesel sends to open, nest and close a transaction is untagged: no app frame sent it.
#[track_caller]
fn assert_untagged(recorded: &[String]) {
    // pg_stat_statements replaces the savepoint's name with `$1`.
    for statement in ["BEGIN", "SAVEPOINT $1", "RELEASE SAVEPOINT $1", "COMMIT"] {
        let sql = one(recorded, statement);
        assert_eq!(sql, statement, "{recorded:#?}");
        assert!(tags(sql).is_empty(), "{sql}");
    }
}

#[test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
fn statements_in_a_transaction_and_its_savepoint_name_their_call_sites() {
    let _turn = DATABASE.blocking_lock();
    let mut conn = setup();
    accounts::transfer(&mut conn, 1, 2, 5).expect("transfer");
    drop(conn);

    let recorded = recorded();
    assert_site(
        one(&recorded, "INSERT INTO \"transfers\""),
        "tests/transactions/accounts.rs:15:9",
        "transfer",
    );
    // Inside the nested transaction, so inside the savepoint.
    assert_site(
        one(&recorded, "UPDATE \"accounts\""),
        "tests/transactions/accounts.rs:22:13",
        "transfer",
    );
    assert_untagged(&recorded);
}

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn async_statements_in_a_transaction_and_its_savepoint_name_their_call_sites() {
    let _turn = DATABASE.lock().await;
    drop(setup());
    let mut conn = AsyncPgConnection::establish(&database_url())
        .await
        .expect("connect");
    assert_eq!(
        accounts::transfer_async(&mut conn, 1, 2, 30)
            .await
            .expect("transfer"),
        70
    );
    drop(conn);

    let recorded = recorded();
    assert_site(
        one(&recorded, "UPDATE \"accounts\""),
        "tests/transactions/accounts.rs:41:9",
        "transfer_async",
    );
    // Inside the nested transaction, so inside the savepoint.
    assert_site(
        one(&recorded, "DELETE FROM \"transfers\""),
        "tests/transactions/accounts.rs:48:13",
        "transfer_async",
    );
    // Sent after an await inside the transaction.
    assert_site(
        one(&recorded, "SELECT \"accounts\".\"balance\""),
        "tests/transactions/accounts.rs:56:9",
        "transfer_async",
    );
    assert_untagged(&recorded);
}
