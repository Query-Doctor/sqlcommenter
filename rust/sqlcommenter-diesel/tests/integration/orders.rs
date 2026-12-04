//! App code on diesel-async's `AsyncPgConnection`, plus the second call site of a shared
//! query shape on a blocking connection.

use diesel::prelude::{ExpressionMethods, PgConnection, QueryDsl, QueryResult, QueryableByName};
use diesel_async::{AsyncPgConnection, RunQueryDsl};
use sqlcommenter_diesel::tag;

use crate::schema::{orders, users};

pub async fn list_orders(conn: &mut AsyncPgConnection, user_id: i32) -> QueryResult<Vec<i32>> {
    tag!(
        orders::table
            .filter(orders::user_id.eq(user_id))
            .order(orders::id)
            .select(orders::id)
    )
    .load(conn)
    .await
}

pub async fn add_order(
    conn: &mut AsyncPgConnection,
    id: i32,
    user_id: i32,
    total: i32,
) -> QueryResult<usize> {
    tag!(diesel::insert_into(orders::table).values((
        orders::id.eq(id),
        orders::user_id.eq(user_id),
        orders::total.eq(total),
    )))
    .execute(conn)
    .await
}

pub struct OrderRepo;

impl OrderRepo {
    pub async fn total_for(&self, conn: &mut AsyncPgConnection, user_id: i32) -> QueryResult<i64> {
        // A query built inside a nested async block names the method.
        let total = async {
            tag!(
                orders::table
                    .filter(orders::user_id.eq(user_id))
                    .select(diesel::dsl::sum(orders::total))
            )
            .get_result::<Option<i64>>(conn)
            .await
        };
        Ok(total.await?.unwrap_or(0))
    }
}

#[derive(QueryableByName)]
pub struct Answer {
    #[diesel(sql_type = diesel::sql_types::Integer)]
    pub answer: i32,
}

/// Raw SQL ending in `;`: the comment must go before it.
pub async fn answer_with_semicolon(conn: &mut AsyncPgConnection) -> QueryResult<i32> {
    let answer: Answer = tag!(diesel::sql_query("select 42 as answer;"))
        .get_result(conn)
        .await?;
    Ok(answer.answer)
}

/// Already ends with a comment, so `tag!` must send it unchanged.
pub async fn answer_with_own_comment(conn: &mut AsyncPgConnection) -> QueryResult<i32> {
    let answer: Answer = tag!(diesel::sql_query(
        "select 43 as answer, 'own' as source /*app='acme'*/"
    ))
    .get_result(conn)
    .await?;
    Ok(answer.answer)
}

/// The same query shape as `users::user_name`, from another call site.
pub fn owner_name(conn: &mut PgConnection, id: i32) -> QueryResult<String> {
    diesel::RunQueryDsl::first(tag!(users::table.find(id).select(users::name)), conn)
}

/// The two call sites of one shape again, on diesel-async.
pub async fn user_name_async(conn: &mut AsyncPgConnection, id: i32) -> QueryResult<String> {
    tag!(users::table.find(id).select(users::name))
        .first(conn)
        .await
}

pub async fn owner_name_async(conn: &mut AsyncPgConnection, id: i32) -> QueryResult<String> {
    tag!(users::table.find(id).select(users::name))
        .first(conn)
        .await
}
