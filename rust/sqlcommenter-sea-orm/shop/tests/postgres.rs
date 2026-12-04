//! Runs the shop's app functions against a real Postgres with pg_stat_statements, then reads
//! back the statement texts Postgres recorded.
//!
//! Needs a database where `pg_stat_statements` is installed:
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:49792/pilot_rust_seaorm \
//!  cargo test -p shop -- --ignored`

use std::collections::BTreeMap;

use sea_orm::{ConnectionTrait, Database, DatabaseConnection, DbErr, EntityTrait, PaginatorTrait};
use shop::entities::user;
use shop::{orders, users};
use sqlcommenter_sea_orm::tag;

fn database_url() -> String {
    std::env::var("SQLCOMMENTER_TEST_DATABASE_URL")
        .expect("set SQLCOMMENTER_TEST_DATABASE_URL to a database with pg_stat_statements")
}

fn tag_value<'a>(sql: &'a str, key: &str) -> Option<&'a str> {
    let start = sql.find(&format!("{key}='"))? + key.len() + 2;
    let len = sql[start..].find('\'')?;
    Some(&sql[start..start + len])
}

async fn recorded(db: &DatabaseConnection, like: &str) -> Result<Vec<String>, DbErr> {
    let rows = db
        .query_all_raw(sea_orm::Statement::from_sql_and_values(
            sea_orm::DbBackend::Postgres,
            "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
             where d.datname = current_database() and query like $1
               and query not like '%pg_stat_statements%'",
            [like.into()],
        ))
        .await?;
    rows.iter().map(|row| row.try_get("", "query")).collect()
}

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn postgres_records_each_statement_with_its_caller() -> Result<(), DbErr> {
    let db = Database::connect(database_url()).await?;
    db.execute_unprepared(
        "drop table if exists orders, users;
         create table users (id serial primary key, name text not null);
         create table orders (id serial primary key, user_id int not null references users, total int not null);
         insert into users (id, name) values (1, 'ada'), (2, 'grace');
         select setval('users_id_seq', 100);
         insert into orders (user_id, total) values (1, 5), (1, 7), (2, 3);",
    )
    .await?;
    db.execute_unprepared(
        "select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()))",
    )
    .await?;

    let ada = users::find_user(&db, 1).await?.expect("ada");
    users::create_user(&db, 3, "hopper").await?;
    let signed_up = users::signup(&db, "lovelace", 40).await?;
    users::rename_user(&db, 2, "grace h").await?;
    let with_orders = users::users_with_orders(&db).await?;
    assert_eq!(with_orders.len(), 4);
    assert_eq!(orders::orders_of(&db, &ada).await?, vec![1, 2]);
    assert_eq!(orders::big_orders(&db, 6).await?, vec![2, 4]);
    assert_eq!(orders::total_spent(&db, 1).await?, 12);
    assert_eq!(orders::count_orders_in_background(&db).await?, 4);
    assert_eq!(orders::stream_largest(&db).await?, vec![40, 7, 5, 3]);
    orders::OrderRepo.refund_largest(&db, signed_up).await?;
    // A query issued from the test itself: its `file` is under `tests/`.
    assert_eq!(user::Entity::find().count(tag!(&db)).await?, 4);
    db.close().await?;

    // A fresh connection, so the statements above are all finished and recorded.
    let reader = Database::connect(database_url()).await?;
    let statements = recorded(&reader, "%func_name%").await?;

    let mut by_func: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for sql in &statements {
        by_func
            .entry(tag_value(sql, "func_name").expect("func_name"))
            .or_default()
            .push(sql);
    }
    assert_eq!(
        by_func.keys().copied().collect::<Vec<_>>(),
        [
            "OrderRepo%3A%3Arefund_largest",
            "big_orders",
            "count_orders_in_background",
            "create_user",
            "find_user",
            "orders_of",
            "postgres_records_each_statement_with_its_caller",
            "rename_user",
            "signup",
            "stream_largest",
            "total_spent",
            "users_with_orders",
        ],
        "recorded: {statements:#?}"
    );
    for (func, sqls) in &by_func {
        let expected_file = match *func {
            "postgres_records_each_statement_with_its_caller" => "shop%2Ftests%2Fpostgres.rs",
            "create_user" | "find_user" | "rename_user" | "signup" | "users_with_orders" => {
                "shop%2Fsrc%2Fusers.rs"
            }
            _ => "shop%2Fsrc%2Forders.rs",
        };
        for sql in sqls {
            let file = tag_value(sql, "file").expect("file");
            assert!(
                file.starts_with(&format!("{expected_file}%3A")),
                "{func}: {sql}"
            );
            assert_eq!(sql.matches("/*").count(), 1, "exactly one comment: {sql}");
            assert!(sql.contains("db_driver='sea-orm'"), "{sql}");
        }
    }
    // sea-orm's nested save opens its own transaction and inserts both rows in it.
    assert_eq!(by_func["signup"].len(), 2, "{:#?}", by_func["signup"]);
    // The select runs on the transaction begun by tag!, the delete through its own tag!.
    let refund = &by_func["OrderRepo%3A%3Arefund_largest"];
    assert_eq!(refund.len(), 2, "{refund:#?}");
    assert_ne!(
        tag_value(refund[0], "file"),
        tag_value(refund[1], "file"),
        "{refund:#?}"
    );
    // Sent as `…$1/*…*/;`. Postgres records the text without the `;`; a comment placed after
    // it would have been dropped.
    let total = by_func["total_spent"][0];
    assert!(
        total.starts_with("select coalesce(sum(total)") && total.ends_with("*/"),
        "{total}"
    );
    Ok(())
}
