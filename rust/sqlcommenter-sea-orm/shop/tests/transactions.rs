//! Statements sent inside sea-orm transactions and savepoints, read back from
//! pg_stat_statements: a statement sent through its own `tag!` carries that call site; one
//! sent on a transaction begun through `tag!` without its own carries the begin site. The
//! `BEGIN`, `SAVEPOINT` and `COMMIT` sea-orm sends itself carry no comment at all, so no
//! library path can appear in `file`.
//!
//! sea-orm sends each statement as it runs, so no write waits for the commit to be sent.
//!
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
//!  cargo test -p shop --test transactions -- --include-ignored`

use sea_orm::{ConnectionTrait, Database, DatabaseConnection, DbErr, Statement};
use shop::checkout;
use sqlcommenter_test_support::{assert_tags, database_url, tags};

/// Tests reset pg_stat_statements for the whole database, so they take turns.
static DATABASE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn setup() -> Result<DatabaseConnection, DbErr> {
    let db = Database::connect(database_url()).await?;
    db.execute_unprepared(
        "drop table if exists orders, users;
         create table users (id serial primary key, name text not null);
         create table orders (id serial primary key, user_id int not null references users, total int not null);
         insert into users (id, name) values (1, 'ada'), (2, 'grace');
         insert into orders (id, user_id, total) values (1, 1, 5), (2, 2, 7);
         select setval('orders_id_seq', 100);
         select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()));",
    )
    .await?;
    Ok(db)
}

/// Every statement recorded since the reset, read on a fresh connection once `db` is closed,
/// so all of them are finished.
async fn recorded(db: DatabaseConnection) -> Result<Vec<String>, DbErr> {
    db.close().await?;
    let reader = Database::connect(database_url()).await?;
    let rows = reader
        .query_all_raw(Statement::from_string(
            sea_orm::DbBackend::Postgres,
            "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
             where d.datname = current_database() and query not like '%pg_stat_statements%'",
        ))
        .await?;
    rows.iter().map(|row| row.try_get("", "query")).collect()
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
        &[
            ("db_driver", "sea-orm"),
            ("file", file),
            ("func_name", func),
        ],
    );
}

/// What sea-orm sends to open, nest and close a transaction is untagged: no app frame sent it.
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
async fn statements_in_the_transaction_callback_name_their_call_sites() -> Result<(), DbErr> {
    let _turn = DATABASE.lock().await;
    let db = setup().await?;
    assert_eq!(checkout::place_order(&db, 1, 9).await?, 2);

    let recorded = recorded(db).await?;
    assert_site(
        one(&recorded, "INSERT INTO \"orders\""),
        "shop/src/checkout.rs:23:21",
        "place_order",
    );
    // Sent after an await inside the transaction.
    assert_site(
        one(&recorded, "SELECT COUNT(*)"),
        "shop/src/checkout.rs:28:24",
        "place_order",
    );
    assert_untagged(&recorded, &["BEGIN", "COMMIT"]);
    Ok(())
}

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn statements_between_begin_and_commit_and_in_a_savepoint_name_their_call_sites()
-> Result<(), DbErr> {
    let _turn = DATABASE.lock().await;
    let db = setup().await?;
    checkout::split_order(&db, 1).await?;

    let recorded = recorded(db).await?;
    assert_site(
        one(&recorded, "UPDATE \"orders\""),
        "shop/src/checkout.rs:42:15",
        "split_order",
    );
    // Inside the savepoint.
    assert_site(
        one(&recorded, "DELETE FROM \"orders\""),
        "shop/src/checkout.rs:47:15",
        "split_order",
    );
    // pg_stat_statements replaces the savepoint's name with `$1`.
    assert_untagged(
        &recorded,
        &["BEGIN", "SAVEPOINT $1", "RELEASE SAVEPOINT $1", "COMMIT"],
    );
    Ok(())
}

/// A limit, pinned: with no `tag!` where they are sent, statements on a transaction begun
/// through `tag!` carry the begin site, also in a function the transaction was passed to and
/// in a savepoint. Rust fixes a call site at compile time, so only a `tag!` written at the
/// statement can name it. The README lists it under Known limits.
#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn untagged_statements_on_a_tagged_transaction_name_its_begin_site() -> Result<(), DbErr> {
    let _turn = DATABASE.lock().await;
    let db = setup().await?;
    checkout::close_account(&db, 2).await?;

    let recorded = recorded(db).await?;
    // Sent from `delete_orders`, which the transaction was passed to.
    assert_site(
        one(&recorded, "DELETE FROM \"orders\""),
        "shop/src/checkout.rs:56:15",
        "close_account",
    );
    // Sent in the savepoint.
    assert_site(
        one(&recorded, "DELETE FROM \"users\""),
        "shop/src/checkout.rs:56:15",
        "close_account",
    );
    assert_untagged(
        &recorded,
        &["BEGIN", "SAVEPOINT $1", "RELEASE SAVEPOINT $1", "COMMIT"],
    );
    Ok(())
}
