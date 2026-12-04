//! App code on a blocking `PgConnection`: a function, a method, a closure and an `INSERT`.

use diesel::prelude::*;
use sqlcommenter_diesel::tag;

use crate::schema::users;

pub fn load_user(conn: &mut PgConnection, id: i32) -> QueryResult<String> {
    tag!(users::table.filter(users::id.eq(id)).select(users::name)).first(conn)
}

pub fn add_user(conn: &mut PgConnection, id: i32, name: &str) -> QueryResult<usize> {
    tag!(diesel::insert_into(users::table).values((users::id.eq(id), users::name.eq(name))))
        .execute(conn)
}

pub struct UserRepo;

impl UserRepo {
    pub fn rename(
        &self,
        conn: &mut PgConnection,
        id: i32,
        name: &str,
    ) -> QueryResult<(i32, String)> {
        // An UPDATE that returns rows goes through `as_query`, not `execute`.
        tag!(diesel::update(users::table.filter(users::id.eq(id))).set(users::name.eq(name)))
            .get_result(conn)
    }
}

pub fn count_users_in_closure(conn: &mut PgConnection) -> QueryResult<i64> {
    let count = |conn: &mut PgConnection| tag!(users::table.count()).get_result(conn);
    count(conn)
}

/// The same query shape as `orders::owner_name`, from another call site.
pub fn user_name(conn: &mut PgConnection, id: i32) -> QueryResult<String> {
    tag!(users::table.find(id).select(users::name)).first(conn)
}

#[derive(Debug, PartialEq, Queryable, Selectable)]
#[diesel(table_name = users)]
pub struct User {
    pub id: i32,
    pub name: String,
}

pub fn list_users(conn: &mut PgConnection) -> QueryResult<Vec<User>> {
    tag!(users::table.order(users::id).select(User::as_select())).get_results(conn)
}

pub fn remove_user(conn: &mut PgConnection, id: i32) -> QueryResult<usize> {
    tag!(diesel::delete(users::table.filter(users::id.eq(id)))).execute(conn)
}
