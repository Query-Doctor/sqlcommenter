//! Two call sites build the same query and run it over one pooled connection. What the
//! connection sent is read from `pg_stat_activity.query`, which holds the last text each
//! backend received, on a second connection; what diesel's statement cache holds is read
//! from `pg_prepared_statements`.
//!
//! diesel has no prepared statement object for app code to hold, so a statement cannot be
//! prepared at one call site and run at another.
//!
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
//!  cargo test --test call_sites -- --include-ignored`

mod owners;

use diesel::prelude::*;
use diesel::r2d2::{ConnectionManager, Pool};
use diesel::sql_types::{BigInt, Integer, Text};
use sqlcommenter_test_support::{assert_tags, database_url};

pub mod schema {
    diesel::table! {
        owners (id) {
            id -> Integer,
            name -> Text,
        }
    }
}

#[derive(QueryableByName)]
struct Pid {
    #[diesel(sql_type = Integer)]
    pid: i32,
}

#[derive(QueryableByName, Debug, PartialEq)]
struct Text1 {
    #[diesel(sql_type = Text)]
    text: String,
}

#[derive(QueryableByName, Debug, PartialEq)]
struct Stat {
    #[diesel(sql_type = Text)]
    query: String,
    #[diesel(sql_type = BigInt)]
    calls: i64,
}

fn backend_pid(conn: &mut PgConnection) -> i32 {
    diesel::sql_query("select pg_backend_pid() as pid")
        .get_result::<Pid>(conn)
        .expect("pid")
        .pid
}

/// The last statement text backend `pid` received.
fn sent(reader: &mut PgConnection, pid: i32) -> String {
    diesel::sql_query("select query as text from pg_stat_activity where pid = $1")
        .bind::<Integer, _>(pid)
        .get_result::<Text1>(reader)
        .expect("pg_stat_activity")
        .text
}

#[track_caller]
fn assert_site(sql: &str, file: &str, func: &str) {
    assert_tags(
        sql,
        &[("db_driver", "diesel"), ("file", file), ("func_name", func)],
    );
}

const OWNER_NAME: &str = "tests/call_sites/owners.rs:13:5";
const INVOICE_OWNER_NAME: &str = "tests/call_sites/owners.rs:18:5";

#[test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
fn two_call_sites_on_one_pooled_connection_each_send_their_own_text() {
    let pool: owners::PgPool = Pool::builder()
        .max_size(1)
        .build(ConnectionManager::new(database_url()))
        .expect("pool");
    let pid = {
        let mut conn = pool.get().expect("pooled connection");
        diesel::connection::SimpleConnection::batch_execute(
            &mut *conn,
            "create table if not exists owners (id int primary key, name text not null);
             insert into owners values (1, 'ada') on conflict do nothing;
             select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()));",
        )
        .expect("set up");
        backend_pid(&mut conn)
    };
    let mut reader = PgConnection::establish(&database_url()).expect("connect");

    assert_eq!(owners::owner_name(&pool, 1).expect("first"), "ada");
    let first = sent(&mut reader, pid);
    assert_eq!(owners::invoice_owner_name(&pool, 1).expect("second"), "ada");
    let second = sent(&mut reader, pid);
    assert_eq!(owners::owner_name(&pool, 1).expect("third"), "ada");
    let third = sent(&mut reader, pid);
    let mut conn = pool.get().expect("pooled connection");
    assert_eq!(
        backend_pid(&mut conn),
        pid,
        "the pool reused its one connection"
    );

    let shape =
        "SELECT \"owners\".\"name\" FROM \"owners\" WHERE (\"owners\".\"id\" = $1) LIMIT $2/*";
    for text in [&first, &second, &third] {
        assert!(text.starts_with(shape), "{text}");
    }
    assert_site(&first, OWNER_NAME, "owner_name");
    assert_site(&second, INVOICE_OWNER_NAME, "invoice_owner_name");
    assert_eq!(third, first);

    // A tagged query is cached by its text, so each call site has its own statement, and the
    // third call reused the first's.
    let cached: Vec<String> = diesel::sql_query(
        "select statement as text from pg_prepared_statements
         where statement like 'SELECT \"owners\".%' order by statement",
    )
    .load::<Text1>(&mut conn)
    .expect("pg_prepared_statements")
    .into_iter()
    .map(|row| row.text)
    .collect();
    assert_eq!(cached.len(), 2, "{cached:#?}");
    assert_site(&cached[0], OWNER_NAME, "owner_name");
    assert_site(&cached[1], INVOICE_OWNER_NAME, "invoice_owner_name");

    // pg_stat_statements keeps only the first text it records for a statement (SPEC.md
    // section 3), and the comment is not part of what makes two statements the same. Both
    // call sites' executions land in the first one's entry.
    let stats = diesel::sql_query(
        "select query, calls from pg_stat_statements s join pg_database d on d.oid = s.dbid
         where d.datname = current_database() and query like 'SELECT \"owners\".%'",
    )
    .load::<Stat>(&mut reader)
    .expect("pg_stat_statements");
    assert_eq!(
        stats,
        [Stat {
            query: first,
            calls: 3
        }]
    );
}
