//! Per-query cost of tagging, without a database: `cargo run --release --example overhead`.
//!
//! The call site's file, line and function are known at compile time, so finding the caller
//! costs nothing at run time. What remains is building the comment (once per call site with
//! the static cache, every call without it) and rendering the SQL with the comment. diesel
//! renders a query with a static `QueryId` only when it first prepares it on a connection, so
//! the rendering cost is paid once per call site per connection, not per query.

use std::hint::black_box;
use std::time::Instant;

use diesel::pg::{Pg, PgQueryBuilder};
use diesel::prelude::*;
use diesel::query_builder::{AsQuery, QueryBuilder, QueryFragment};
use sqlcommenter_diesel::{DB_DRIVER, tag};

diesel::table! {
    users (id) {
        id -> Integer,
        name -> Text,
        email -> Text,
    }
}

const ITERATIONS: u32 = 2_000_000;

fn measure(label: &str, mut op: impl FnMut()) {
    for _ in 0..ITERATIONS / 10 {
        op();
    }
    let start = Instant::now();
    for _ in 0..ITERATIONS {
        op();
    }
    let ns = start.elapsed().as_nanos() as f64 / f64::from(ITERATIONS);
    println!("{label:<52} {ns:>8.1} ns/query");
}

fn render(query: &impl QueryFragment<Pg>) -> String {
    let mut builder = PgQueryBuilder::default();
    query.to_sql(&mut builder, &Pg).expect("renders");
    builder.finish()
}

fn load_user() {
    measure("comment, rebuilt every call (no cache)", || {
        fn __sqlcommenter_caller() {}
        black_box(sqlcommenter_core::build_comment(
            DB_DRIVER,
            sqlcommenter_core::type_name_of(__sqlcommenter_caller),
            module_path!(),
            file!(),
            line!(),
            column!(),
        ));
    });
    measure("tag! on a query (comment cached per call site)", || {
        black_box(tag!(black_box(users::table.filter(users::id.eq(1)))));
    });
    measure("render SQL, untagged (paid once per connection)", || {
        black_box(render(&users::table.filter(users::id.eq(1)).as_query()));
    });
    measure("render SQL, tagged (paid once per connection)", || {
        black_box(render(
            &tag!(users::table.filter(users::id.eq(1))).as_query(),
        ));
    });
}

fn main() {
    load_user();
}
