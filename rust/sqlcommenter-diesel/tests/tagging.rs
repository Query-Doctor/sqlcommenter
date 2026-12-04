//! The SQL `tag!` renders and the prepared-statement cache key it reports, without a database.

use diesel::pg::Pg;
use diesel::prelude::*;
use diesel::query_builder::{AsQuery, QueryId};
use sqlcommenter_diesel::tag;

diesel::table! {
    users (id) {
        id -> Integer,
        name -> Text,
    }
}

/// The SQL diesel sends for `query`, without the bind values.
fn sql<Q: diesel::query_builder::QueryFragment<Pg>>(query: &Q) -> String {
    let rendered = diesel::debug_query::<Pg, _>(query).to_string();
    rendered
        .rsplit_once(" -- binds: ")
        .map_or(rendered.clone(), |(sql, _)| sql.to_owned())
}

fn query_id<Q: QueryId>(_: &Q) -> Option<std::any::TypeId> {
    Q::query_id()
}

fn file_at(line: u32, column: u32) -> String {
    format!("tests%2Ftagging.rs%3A{line}%3A{column}")
}

fn load_user_query() -> (String, u32) {
    let query = tag!(users::table.filter(users::id.eq(1)).select(users::name));
    (sql(&query.as_query()), line!() - 1)
}

#[test]
fn a_builder_query_ends_with_the_comment_naming_its_caller() {
    let (sql, line) = load_user_query();
    assert_eq!(
        sql,
        format!(
            "SELECT \"users\".\"name\" FROM \"users\" WHERE (\"users\".\"id\" = $1)\
             /*db_driver='diesel',file='{}',func_name='load_user_query'*/",
            file_at(line, 17)
        )
    );
}

#[test]
fn first_tags_the_query_it_limits() {
    // `RunQueryDsl::first` calls `LimitDsl::limit(self, 1)` on the tagged query.
    let (tagged, line) = (tag!(users::table), line!());
    let sql = sql(&diesel::query_dsl::methods::LimitDsl::limit(tagged, 1).as_query());
    assert_eq!(
        sql,
        format!(
            "SELECT \"users\".\"id\", \"users\".\"name\" FROM \"users\" LIMIT $1\
             /*db_driver='diesel',file='{}',func_name='first_tags_the_query_it_limits'*/",
            file_at(line, 27)
        )
    );
}

#[test]
fn an_insert_is_tagged() {
    let query = tag!(diesel::insert_into(users::table).values(users::name.eq("ada")));
    assert!(
        sql(&query).starts_with(
            "INSERT INTO \"users\" (\"name\") VALUES ($1)/*db_driver='diesel',file='tests%2Ftagging.rs%3A"
        ),
        "{}",
        sql(&query)
    );
}

#[test]
fn raw_sql_ending_in_a_semicolon_keeps_the_semicolon_last() {
    let query = tag!(diesel::sql_query("select 1 ;\n"));
    let sql = sql(&query);
    assert!(sql.starts_with("select 1/*db_driver='diesel',"), "{sql}");
    assert!(sql.ends_with("*/;"), "{sql}");
}

#[test]
fn raw_sql_that_already_ends_in_a_comment_is_sent_unchanged() {
    let query = tag!(diesel::sql_query("select 1 /*app='own'*/;"));
    assert_eq!(sql(&query), "select 1 /*app='own'*/;");
}

#[test]
fn a_leading_comment_does_not_stop_the_tag() {
    let query = tag!(diesel::sql_query("/*hint*/ select 1"));
    assert!(sql(&query).starts_with("/*hint*/ select 1/*db_driver='diesel',"));
}

struct UserRepo;

impl UserRepo {
    fn find(&self) -> String {
        sql(&tag!(users::table.select(users::name)).as_query())
    }

    async fn find_async(&self) -> String {
        let run = || sql(&tag!(users::table.select(users::name)).as_query());
        run()
    }
}

/// The `func_name` value, decoded (these names hold no character but `:` that is encoded).
fn func_name(sql: &str) -> String {
    let start = sql.find("func_name='").expect("has func_name") + "func_name='".len();
    sql[start..start + sql[start..].find('\'').expect("closed")].replace("%3A", ":")
}

#[test]
fn methods_closures_and_async_bodies_name_the_enclosing_function() {
    assert_eq!(func_name(&UserRepo.find()), "UserRepo::find");
    let async_sql = tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("runtime")
        .block_on(UserRepo.find_async());
    assert_eq!(func_name(&async_sql), "UserRepo::find_async");
}

fn same_shape_at_site_a() -> impl QueryId {
    tag!(users::table.filter(users::id.eq(1)).select(users::name)).as_query()
}

fn same_shape_at_site_b() -> impl QueryId {
    tag!(users::table.filter(users::id.eq(1)).select(users::name)).as_query()
}

/// diesel keys its prepared-statement cache by this id, so two call sites sharing one would
/// send the first one's comment from both.
#[test]
fn each_call_site_has_its_own_statement_cache_key() {
    let a = query_id(&same_shape_at_site_a());
    let b = query_id(&same_shape_at_site_b());
    assert!(a.is_some(), "a builder query keeps a static cache key");
    assert_ne!(a, b);
    assert_eq!(a, query_id(&same_shape_at_site_a()));
}

#[test]
fn a_query_without_a_static_key_stays_keyed_by_its_text() {
    let query = tag!(users::table.into_boxed::<Pg>().select(users::name));
    assert_eq!(query_id(&query.as_query()), None);
}
