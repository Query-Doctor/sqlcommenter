//! What `tag!` sends, read from sea-orm's mock connection log: no database needed.

use std::collections::BTreeMap;

use sea_orm::{
    ConnectionTrait, DatabaseConnection, DbBackend, EntityTrait, MockDatabase, MockExecResult,
    Statement, TransactionTrait,
};
use sqlcommenter_sea_orm::tag;

mod widget {
    use sea_orm::entity::prelude::*;

    #[sea_orm::model]
    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
    #[sea_orm(table_name = "widgets")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i32,
        pub name: String,
    }

    impl ActiveModelBehavior for ActiveModel {}
}

fn mock() -> MockDatabase {
    MockDatabase::new(DbBackend::Postgres)
}

fn row(id: i32) -> BTreeMap<&'static str, sea_orm::Value> {
    BTreeMap::from([("id", id.into()), ("name", "w".into())])
}

fn sent(db: DatabaseConnection) -> Vec<String> {
    db.into_transaction_log()
        .iter()
        .flat_map(|txn| txn.statements().iter().map(|s| s.sql.clone()))
        .collect()
}

fn raw(sql: &str) -> Statement {
    Statement::from_string(DbBackend::Postgres, sql)
}

fn comment_at(line: u32, column: u32, func: &str) -> String {
    format!("/*db_driver='sea-orm',file='tests%2Fmock.rs%3A{line}%3A{column}',func_name='{func}'*/")
}

#[tokio::test]
async fn a_built_query_ends_with_the_call_site_comment() {
    let db = mock().append_query_results([[row(1)]]).into_connection();
    let (found, line) = (
        widget::Entity::find_by_id(1).one(tag!(&db)).await.unwrap(),
        line!(),
    );
    assert_eq!(found.map(|w| w.id), Some(1));
    assert_eq!(
        sent(db),
        [format!(
            r#"SELECT "widgets"."id", "widgets"."name" FROM "widgets" WHERE "widgets"."id" = $1 LIMIT $2{}"#,
            comment_at(
                line - 1,
                43,
                "a_built_query_ends_with_the_call_site_comment"
            )
        )]
    );
}

#[tokio::test]
async fn placement_follows_the_spec() {
    let db = mock()
        .append_query_results([Vec::<BTreeMap<&str, sea_orm::Value>>::new()])
        .append_query_results([Vec::<BTreeMap<&str, sea_orm::Value>>::new()])
        .append_exec_results([MockExecResult::default()])
        .into_connection();
    let tagged = tag!(&db);
    let line = line!() - 1;
    tagged.query_all_raw(raw("select 1 ;")).await.unwrap();
    tagged
        .query_all_raw(raw("select 2 /*app='acme'*/;"))
        .await
        .unwrap();
    tagged.execute_unprepared("vacuum widgets").await.unwrap();
    let comment = comment_at(line, 18, "placement_follows_the_spec");
    assert_eq!(
        sent(db),
        [
            format!("select 1{comment};"),
            "select 2 /*app='acme'*/;".to_string(),
            format!("vacuum widgets{comment}"),
        ]
    );
}

async fn rename_in_transaction(db: &DatabaseConnection) -> Result<(), sea_orm::DbErr> {
    tag!(db)
        .transaction::<_, (), sea_orm::DbErr>(|txn| {
            Box::pin(async move {
                txn.execute_raw(raw("update widgets set name = 'a'"))
                    .await?;
                tag!(txn)
                    .execute_raw(raw("update widgets set name = 'b'"))
                    .await?;
                Ok(())
            })
        })
        .await
        .map_err(|e| sea_orm::DbErr::Custom(e.to_string()))
}

#[tokio::test]
async fn a_transaction_carries_the_begin_site_and_an_inner_tag_wins() {
    let db = mock()
        .append_exec_results([MockExecResult::default(), MockExecResult::default()])
        .into_connection();
    rename_in_transaction(&db).await.unwrap();
    let statements = sent(db);
    let updates: Vec<&String> = statements
        .iter()
        .filter(|s| s.starts_with("update"))
        .collect();
    assert_eq!(updates.len(), 2, "{statements:#?}");
    assert!(
        updates[0].starts_with(
            "update widgets set name = 'a'/*db_driver='sea-orm',file='tests%2Fmock.rs%3A"
        ) && updates[0].ends_with(",func_name='rename_in_transaction'*/"),
        "{statements:#?}"
    );
    assert_eq!(
        updates[0].matches("/*").count(),
        1,
        "one comment: {statements:#?}"
    );
    assert_ne!(
        &updates[0]["update widgets set name = 'a'".len()..],
        &updates[1]["update widgets set name = 'b'".len()..],
        "the inner tag! names its own line: {statements:#?}"
    );
    assert_eq!(
        updates[1].matches("/*").count(),
        1,
        "one comment: {statements:#?}"
    );
}

#[tokio::test]
async fn a_begun_transaction_tags_until_commit() {
    let db = mock()
        .append_exec_results([MockExecResult::default()])
        .into_connection();
    let (txn, line) = (tag!(&db).begin().await.unwrap(), line!());
    txn.execute_raw(raw("delete from widgets")).await.unwrap();
    sea_orm::TransactionSession::commit(txn).await.unwrap();
    let statements = sent(db);
    assert!(
        statements.contains(&format!(
            "delete from widgets{}",
            comment_at(line, 24, "a_begun_transaction_tags_until_commit")
        )),
        "{statements:#?}"
    );
}
