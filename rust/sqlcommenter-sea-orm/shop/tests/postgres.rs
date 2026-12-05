//! Runs the shop's app functions against a real Postgres with pg_stat_statements, then reads
//! back the statement texts Postgres recorded.
//!
//! Needs a database where `pg_stat_statements` is installed:
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
//!  cargo test -p shop --test postgres -- --include-ignored`

use std::collections::{BTreeMap, BTreeSet};

use sea_orm::{ConnectionTrait, Database, DatabaseConnection, DbErr, EntityTrait, PaginatorTrait};
use shop::entities::user;
use shop::{orders, users};
use sqlcommenter_sea_orm::tag;
use sqlcommenter_test_support::{database_url, tags};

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
    assert_eq!(orders::answer_with_own_comment(&db).await?, 42);
    // A query issued from the test itself: its `file` is under `tests/`.
    assert_eq!(user::Entity::find().count(tag!(&db)).await?, 4);
    db.close().await?;

    // A fresh connection, so the statements above are all finished and recorded.
    let reader = Database::connect(database_url()).await?;
    let statements = recorded(&reader, "%func_name%").await?;

    // Each statement decoded as Query Doctor reads it: function, then the exact call sites.
    let mut by_func: BTreeMap<String, Vec<&str>> = BTreeMap::new();
    let mut sites: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for sql in &statements {
        let tags = tags(sql);
        assert_eq!(tags["db_driver"], "sea-orm", "{sql}");
        assert_eq!(sql.matches("/*").count(), 1, "exactly one comment: {sql}");
        by_func
            .entry(tags["func_name"].clone())
            .or_default()
            .push(sql);
        sites
            .entry(tags["func_name"].clone())
            .or_default()
            .insert(tags["file"].clone());
    }
    let expected = |pairs: &[(&str, &[&str])]| -> BTreeMap<String, BTreeSet<String>> {
        pairs
            .iter()
            .map(|(func, files)| {
                let files = files.iter().map(|f| (*f).to_owned()).collect();
                ((*func).to_owned(), files)
            })
            .collect()
    };
    assert_eq!(
        sites,
        expected(&[
            (
                "OrderRepo::refund_largest",
                // The select runs on the transaction begun at 63, so it carries that `tag!`;
                // the delete goes through its own `tag!` at 73. A limit: see README.
                &["shop/src/orders.rs:63:9", "shop/src/orders.rs:73:35"],
            ),
            ("big_orders", &["shop/src/orders.rs:21:14"]),
            ("count_orders_in_background", &["shop/src/orders.rs:40:59"]),
            ("create_user", &["shop/src/users.rs:23:45"]),
            ("find_user", &["shop/src/users.rs:11:38"]),
            ("orders_of", &["shop/src/orders.rs:13:55"]),
            (
                "postgres_records_each_statement_with_its_caller",
                &["shop/tests/postgres.rs:61:43"],
            ),
            ("rename_user", &["shop/src/users.rs:53:11"]),
            ("signup", &["shop/src/users.rs:31:15"]),
            ("stream_largest", &["shop/src/orders.rs:48:14"]),
            ("total_spent", &["shop/src/orders.rs:33:15"]),
            ("users_with_orders", &["shop/src/users.rs:42:14"]),
        ]),
        "recorded: {statements:#?}"
    );
    // sea-orm's nested save opens its own transaction and inserts both rows in it.
    assert_eq!(by_func["signup"].len(), 2, "{:#?}", by_func["signup"]);
    // Sent as `…$1/*…*/;`. Postgres records the text without the `;`; a comment placed after
    // it would have been dropped.
    assert_eq!(
        by_func["total_spent"],
        [
            "select coalesce(sum(total), $2)::int4 as spent from orders where user_id = $1/*db_driver='sea-orm',file='shop%2Fsrc%2Forders.rs%3A33%3A15',func_name='total_spent'*/"
        ]
    );
    assert_eq!(
        recorded(&reader, "%answer%").await?,
        ["select $1 as answer /*app='acme'*/"]
    );
    Ok(())
}
