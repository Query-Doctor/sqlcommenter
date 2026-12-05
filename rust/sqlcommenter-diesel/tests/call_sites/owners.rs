//! App code: two call sites that build the same query, each taking a connection from the pool.

use diesel::prelude::*;
use diesel::r2d2::{ConnectionManager, Pool};
use sqlcommenter_diesel::tag;

use crate::schema::owners;

pub type PgPool = Pool<ConnectionManager<PgConnection>>;

pub fn owner_name(pool: &PgPool, id: i32) -> QueryResult<String> {
    let mut conn = pool.get().expect("pooled connection");
    tag!(owners::table.find(id).select(owners::name)).first(&mut conn)
}

pub fn invoice_owner_name(pool: &PgPool, id: i32) -> QueryResult<String> {
    let mut conn = pool.get().expect("pooled connection");
    tag!(owners::table.find(id).select(owners::name)).first(&mut conn)
}
