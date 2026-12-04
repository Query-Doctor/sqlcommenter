//! App code: one call site per connection type that handlers on several routes, and code
//! outside any request, all reach.

use diesel::prelude::{PgConnection, QueryDsl, QueryResult};
use diesel_async::AsyncPgConnection;
use sqlcommenter_diesel::tag;

use crate::schema::routed_users;

pub fn load_user(conn: &mut PgConnection, id: i32) -> QueryResult<String> {
    use diesel::RunQueryDsl;
    tag!(routed_users::table.find(id).select(routed_users::name)).first(conn)
}

pub async fn load_user_async(conn: &mut AsyncPgConnection, id: i32) -> QueryResult<String> {
    use diesel_async::RunQueryDsl;
    tag!(routed_users::table.find(id).select(routed_users::name))
        .first(conn)
        .await
}
