//! App code: one call site that handlers on several routes, and code outside any request,
//! all reach. `prepare_cached` keys by text, so each route prepares its own statement.

use sqlcommenter_tokio_postgres::sql;

pub async fn load_user(pool: &deadpool_postgres::Pool, id: i32) -> String {
    let client = pool.get().await.expect("pooled connection");
    let statement = client
        .prepare_cached(sql!("select name from routed_users where id = $1"))
        .await
        .expect("prepare");
    client
        .query_one(&statement, &[&id])
        .await
        .expect("query")
        .get(0)
}

/// A second call site, for a second route in the concurrent-request tests.
pub async fn shout_user(pool: &deadpool_postgres::Pool, id: i32) -> String {
    let client = pool.get().await.expect("pooled connection");
    client
        .query_one(
            sql!("select upper(name) from routed_users where id = $1"),
            &[&id],
        )
        .await
        .expect("query")
        .get(0)
}
