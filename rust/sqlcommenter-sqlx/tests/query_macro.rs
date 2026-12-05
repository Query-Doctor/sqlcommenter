//! `sqlx::query!` checks its SQL at compile time; `tag!` must send that exact text plus the
//! comment. Build and run with:
//! `DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
//!  cargo test --features query-macro-test --test query_macro`

use sqlcommenter_sqlx::tag;
use sqlcommenter_test_support::assert_tags;
use sqlx::{Connection, PgConnection};

async fn answer_from_macro(conn: &mut PgConnection) -> sqlx::Result<Option<i32>> {
    let row = sqlx::query!("select $1::int4 as answer_from_macro", 7)
        .fetch_one(tag!(&mut *conn))
        .await?;
    Ok(row.answer_from_macro)
}

#[tokio::test]
async fn query_macro_text_reaches_postgres_unchanged_plus_the_comment() -> sqlx::Result<()> {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    let mut conn = PgConnection::connect(&url).await?;
    sqlx::query(
        "select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()))",
    )
    .execute(&mut conn)
    .await?;

    assert_eq!(answer_from_macro(&mut conn).await?, Some(7));

    let recorded: Vec<String> = sqlx::query_scalar(
        "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
         where d.datname = current_database() and query like '%answer_from_macro%'
           and query not like '%pg_stat_statements%'",
    )
    .fetch_all(&mut conn)
    .await?;
    let [sql] = recorded.as_slice() else {
        panic!("expected one statement, got {recorded:#?}");
    };
    assert!(
        sql.starts_with("select $1::int4 as answer_from_macro/*"),
        "{sql}"
    );
    assert_tags(
        sql,
        &[
            ("db_driver", "sqlx"),
            ("file", "tests/query_macro.rs:12:20"),
            ("func_name", "answer_from_macro"),
        ],
    );
    Ok(())
}
