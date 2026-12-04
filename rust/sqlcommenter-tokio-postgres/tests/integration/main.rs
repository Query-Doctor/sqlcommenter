//! Runs app functions from two files against a real Postgres with pg_stat_statements, then
//! reads back the statement texts Postgres recorded.
//!
//! Needs a database where `pg_stat_statements` is installed:
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:49792/pilot_rust_tokiopg \
//!  cargo test --test integration -- --ignored`

mod orders;
mod users;

use std::collections::BTreeMap;

use sqlcommenter_tokio_postgres::sql;
use tokio_postgres::{Client, Config, Error, NoTls};

fn config() -> Config {
    std::env::var("SQLCOMMENTER_TEST_DATABASE_URL")
        .expect("set SQLCOMMENTER_TEST_DATABASE_URL to a database with pg_stat_statements")
        .parse()
        .expect("a postgres:// URL")
}

async fn connect() -> Result<Client, Error> {
    let (client, connection) = config().connect(NoTls).await?;
    tokio::spawn(connection);
    Ok(client)
}

fn deadpool() -> deadpool_postgres::Pool {
    let manager = deadpool_postgres::Manager::from_config(
        config(),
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

fn tag_value<'a>(sql: &'a str, key: &str) -> Option<&'a str> {
    let start = sql.rfind(&format!("{key}='"))? + key.len() + 2;
    let len = sql[start..].find('\'')?;
    Some(&sql[start..start + len])
}

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn postgres_records_each_statement_with_its_caller() -> Result<(), Error> {
    let mut client = connect().await?;
    client
        .batch_execute(
            "drop table if exists orders, users;
             create table users (id int primary key, name text);
             create table orders (id int primary key, user_id int not null, total int not null);
             insert into users values (1, 'ada'), (2, 'grace');
             insert into orders values (10, 1, 5), (11, 1, 7), (12, 2, 3);",
        )
        .await?;
    let deadpool = deadpool();
    let bb8 = bb8::Pool::builder()
        .max_size(1)
        .build(bb8_postgres::PostgresConnectionManager::new(
            config(),
            NoTls,
        ))
        .await?;
    // Open the pooled connections first, so their own setup is not counted below.
    drop(deadpool.get().await.expect("pooled connection"));
    drop(bb8.get().await.expect("pooled connection"));
    client
        .execute(
            "select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()))",
            &[],
        )
        .await?;

    assert_eq!(users::load_user(&client, 1).await?, "ada");
    assert_eq!(users::rename_user(&deadpool, 2, "hopper").await?, 1);
    assert_eq!(users::count_users_in_background(&deadpool).await?, 2);
    {
        let tx = client.transaction().await?;
        assert_eq!(orders::list_orders(&tx, 1).await?, vec![10, 11]);
        tx.commit().await?;
    }
    {
        let pooled = deadpool.get().await.expect("pooled connection");
        for _ in 0..2 {
            assert_eq!(orders::OrderRepo.total_for(&pooled, 1).await?, Some(12));
        }
        assert_eq!(
            pooled.statement_cache.size(),
            1,
            "one cached statement per call site"
        );
    }
    assert_eq!(orders::find_order_owner(&client, 12).await?, Some(2));
    assert_eq!(orders::count_large_orders(&bb8, 4).await?, 2);
    assert_eq!(orders::answer_with_own_comment(&client).await?, 42);
    // A call site in the test itself: its file is under tests/.
    let row = client
        .query_one(sql!("select count(*) from orders"), &[])
        .await?;
    assert_eq!(row.get::<_, i64>(0), 3);
    drop(deadpool);
    drop(bb8);
    drop(client);

    // A fresh connection, so the statements above are all finished and recorded.
    let reader = connect().await?;
    let recorded: Vec<String> = reader
        .query(
            "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
             where d.datname = current_database() and query like '%func_name%'
               and query not like '%pg_stat_statements%'",
            &[],
        )
        .await?
        .iter()
        .map(|row| row.get(0))
        .collect();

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
            "count_large_orders",
            "count_users_in_background",
            "find_order_owner",
            "list_orders",
            "load_user",
            "postgres_records_each_statement_with_its_caller",
            "rename_user",
        ],
        "recorded: {recorded:#?}"
    );
    assert_eq!(
        recorded.len(),
        by_func.len(),
        "one text per call site: {recorded:#?}"
    );
    for (func, sql) in &by_func {
        let file = tag_value(sql, "file").expect("file");
        let expected = if func.starts_with("postgres_records") {
            "main.rs"
        } else if func.contains("user") {
            "users.rs"
        } else {
            "orders.rs"
        };
        assert!(
            file.starts_with(&format!("tests%2Fintegration%2F{expected}%3A")),
            "{func}: {sql}"
        );
        assert_eq!(sql.matches("/*").count(), 1, "exactly one comment: {sql}");
        assert!(sql.contains("/*db_driver='tokio-postgres',"), "{sql}");
    }
    // Sent as `…/*…*/;`. Postgres drops the `;` and keeps the comment; a comment after
    // the `;` would have been dropped instead.
    let background = by_func["count_users_in_background"];
    assert!(
        background.starts_with("select count(*) from users where name is not null/*"),
        "{background}"
    );

    let untouched: Vec<String> = reader
        .query(
            "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
             where d.datname = current_database() and query like '%answer%'
               and query not like '%pg_stat_statements%'",
            &[],
        )
        .await?
        .iter()
        .map(|row| row.get(0))
        .collect();
    assert_eq!(untouched, ["select $1 as answer /*app='acme'*/"]);
    Ok(())
}
