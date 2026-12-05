//! Runs app functions from two files against a real Postgres with pg_stat_statements, through
//! diesel's blocking `PgConnection` and diesel-async's `AsyncPgConnection`, then reads back the
//! statement texts Postgres prepared and recorded.
//!
//! No lazy-loading test: diesel loads no relation implicitly; `belonging_to` is a query the app
//! writes, and tags, like any other.
//!
//! Needs a database where `pg_stat_statements` is installed, and libpq to link diesel:
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
//!  cargo test --test integration -- --include-ignored`

mod orders;
mod users;

use std::collections::BTreeMap;

use diesel::prelude::{Connection, PgConnection, QueryableByName};
use diesel::sql_types::Text;
use diesel_async::{AsyncConnection, AsyncPgConnection};
use sqlcommenter_test_support::{database_url, tags};

pub mod schema {
    diesel::table! {
        users (id) {
            id -> Integer,
            name -> Text,
        }
    }

    diesel::table! {
        orders (id) {
            id -> Integer,
            user_id -> Integer,
            total -> Integer,
        }
    }
}

#[derive(QueryableByName)]
struct Text1 {
    #[diesel(sql_type = Text)]
    text: String,
}

const PREPARED_TAGGED: &str = "select statement as text from pg_prepared_statements where statement like '%func_name%' and statement not like '%pg_prepared_statements%'";

fn texts(conn: &mut PgConnection, sql: &str) -> Vec<String> {
    diesel::RunQueryDsl::load::<Text1>(diesel::sql_query(sql), conn)
        .expect("read texts")
        .into_iter()
        .map(|row| row.text)
        .collect()
}

async fn texts_async(conn: &mut AsyncPgConnection, sql: &str) -> Vec<String> {
    diesel_async::RunQueryDsl::load::<Text1>(diesel::sql_query(sql), conn)
        .await
        .expect("read texts")
        .into_iter()
        .map(|row| row.text)
        .collect()
}

/// Maps each statement's decoded `func_name` to its `file`, checking it has exactly one
/// comment, from diesel.
fn files_by_func(statements: &[String]) -> BTreeMap<String, String> {
    statements
        .iter()
        .map(|sql| {
            let tags = tags(sql);
            assert_eq!(tags["db_driver"], "diesel", "{sql}");
            assert_eq!(sql.matches("/*").count(), 1, "exactly one comment: {sql}");
            assert!(sql.ends_with("*/"), "{sql}");
            (tags["func_name"].clone(), tags["file"].clone())
        })
        .collect()
}

fn sites(expected: &[(&str, &str)]) -> BTreeMap<String, String> {
    expected
        .iter()
        .map(|(func, file)| ((*func).to_owned(), format!("tests/integration/{file}")))
        .collect()
}

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn postgres_receives_each_statement_with_its_own_caller() {
    let mut conn = PgConnection::establish(&database_url()).expect("connect");
    diesel::connection::SimpleConnection::batch_execute(
        &mut conn,
        "drop table if exists orders, users;
         create table users (id int primary key, name text not null);
         create table orders (id int primary key, user_id int not null, total int not null);
         insert into orders values (10, 1, 5), (11, 1, 7), (12, 2, 3);
         select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()));",
    )
    .expect("set up");

    // Blocking connection.
    assert_eq!(users::add_user(&mut conn, 1, "ada").expect("add"), 1);
    assert_eq!(users::add_user(&mut conn, 2, "grace").expect("add"), 1);
    assert_eq!(users::load_user(&mut conn, 1).expect("load"), "ada");
    assert_eq!(
        users::UserRepo
            .rename(&mut conn, 2, "hopper")
            .expect("rename"),
        (2, "hopper".to_owned())
    );
    assert_eq!(users::count_users_in_closure(&mut conn).expect("count"), 2);
    assert_eq!(users::add_user(&mut conn, 3, "temp").expect("add"), 1);
    assert_eq!(users::remove_user(&mut conn, 3).expect("remove"), 1);
    assert_eq!(
        users::list_users(&mut conn).expect("list"),
        [
            users::User {
                id: 1,
                name: "ada".to_owned()
            },
            users::User {
                id: 2,
                name: "hopper".to_owned()
            },
        ]
    );

    // Two call sites, one query shape, one connection: A, B, A. diesel prepares one statement
    // per cache key, so both must be prepared, each with its own file and func_name.
    assert_eq!(users::user_name(&mut conn, 1).expect("a"), "ada");
    assert_eq!(orders::owner_name(&mut conn, 2).expect("b"), "hopper");
    assert_eq!(users::user_name(&mut conn, 2).expect("a again"), "hopper");
    // diesel never caches an UPDATE (update_statement/mod.rs marks it unsafe to cache), so
    // `UserRepo::rename` is checked in pg_stat_statements below instead. `user_name` and
    // `owner_name` build one query shape; each is prepared under its own call site.
    let prepared = texts(&mut conn, PREPARED_TAGGED);
    let blocking_sites = sites(&[
        ("add_user", "users.rs:13:5"),
        ("count_users_in_closure", "users.rs:33:43"),
        ("list_users", "users.rs:50:5"),
        ("load_user", "users.rs:9:5"),
        ("owner_name", "orders.rs:80:32"),
        ("remove_user", "users.rs:54:5"),
        ("user_name", "users.rs:39:5"),
    ]);
    assert_eq!(files_by_func(&prepared), blocking_sites, "{prepared:#?}");
    // One statement per call site: the third call (A again) reused A's statement.
    assert_eq!(prepared.len(), 7, "{prepared:#?}");

    // diesel-async.
    let mut aconn = AsyncPgConnection::establish(&database_url())
        .await
        .expect("connect");
    assert_eq!(
        orders::add_order(&mut aconn, 13, 2, 4).await.expect("add"),
        1
    );
    assert_eq!(
        orders::list_orders(&mut aconn, 1).await.expect("list"),
        vec![10, 11]
    );
    assert_eq!(
        orders::OrderRepo
            .total_for(&mut aconn, 1)
            .await
            .expect("total"),
        12
    );
    assert_eq!(
        orders::answer_with_semicolon(&mut aconn)
            .await
            .expect("answer"),
        42
    );
    assert_eq!(
        orders::answer_with_own_comment(&mut aconn)
            .await
            .expect("answer"),
        43
    );
    assert_eq!(
        orders::user_name_async(&mut aconn, 1).await.expect("a"),
        "ada"
    );
    assert_eq!(
        orders::owner_name_async(&mut aconn, 2).await.expect("b"),
        "hopper"
    );
    assert_eq!(
        orders::user_name_async(&mut aconn, 2)
            .await
            .expect("a again"),
        "hopper"
    );
    let prepared = texts_async(&mut aconn, PREPARED_TAGGED).await;
    let async_sites = sites(&[
        ("OrderRepo::total_for", "orders.rs:42:13"),
        ("add_order", "orders.rs:27:5"),
        ("list_orders", "orders.rs:11:5"),
        ("owner_name_async", "orders.rs:91:5"),
        ("user_name_async", "orders.rs:85:5"),
    ]);
    assert_eq!(files_by_func(&prepared), async_sites, "{prepared:#?}");
    assert_eq!(prepared.len(), 5, "{prepared:#?}");

    // What pg_stat_statements kept. Statements with the same shape share one entry, which
    // keeps the first text it saw (SPEC section 3), so only some call sites appear here.
    drop(aconn);
    drop(conn);
    let mut reader = PgConnection::establish(&database_url()).expect("connect");
    let recorded = texts(
        &mut reader,
        "select query as text from pg_stat_statements s join pg_database d on d.oid = s.dbid
         where d.datname = current_database() and query like '%func_name%'
           and query not like '%pg_stat_statements%' and query not like '%pg_prepared_statements%'",
    );
    let mut every_site = sites(&[
        ("UserRepo::rename", "users.rs:27:9"),
        ("answer_with_semicolon", "orders.rs:62:26"),
    ]);
    every_site.extend(blocking_sites);
    every_site.extend(async_sites);
    let kept = files_by_func(&recorded);
    assert!(kept.contains_key("UserRepo::rename"), "{recorded:#?}");
    for (func, file) in &kept {
        assert_eq!(Some(file), every_site.get(func), "{func}: {recorded:#?}");
    }
    // Raw SQL sent as `…;`: the comment went before the `;`, which Postgres drops.
    assert!(
        recorded.contains(
            &"select $1 as answer/*db_driver='diesel',file='tests%2Fintegration%2Forders.rs%3A62%3A26',func_name='answer_with_semicolon'*/"
                .to_owned()
        ),
        "{recorded:#?}"
    );

    let untouched = texts(
        &mut reader,
        "select query as text from pg_stat_statements s join pg_database d on d.oid = s.dbid
         where d.datname = current_database() and query like '%app=%'
           and query not like '%pg_stat_statements%'",
    );
    assert_eq!(
        untouched,
        ["select $1 as answer, $2 as source /*app='acme'*/"],
        "{untouched:#?}"
    );
}
