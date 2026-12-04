//! Per-query cost of tagging, without a database: `cargo run --release --example overhead`.
//!
//! The call site's file, line and function are known at compile time, so finding the caller
//! costs nothing at run time. `sql!` builds the tagged text on its first call and then reads
//! it from a static; SQL built at run time pays for `tag_sql` on every call. During a request,
//! `sql!` tags the SQL with a copy of the comment that carries the request's keys.

use std::hint::black_box;
use std::time::Instant;

use sqlcommenter_axum::RequestKeys;
use sqlcommenter_tokio_postgres::{
    __private::sqlcommenter_core, DB_DRIVER, caller_comment, sql, tag_sql,
};

const ITERATIONS: u32 = 5_000_000;
const SQL: &str = "select id, name, email from users where id = $1";

fn measure(label: &str, mut op: impl FnMut()) {
    for _ in 0..ITERATIONS / 10 {
        op();
    }
    let start = Instant::now();
    for _ in 0..ITERATIONS {
        op();
    }
    let ns = start.elapsed().as_nanos() as f64 / f64::from(ITERATIONS);
    println!("{label:<48} {ns:>8.1} ns/query");
}

fn load_user() {
    measure("comment rebuilt every call (no cache)", || {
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
    measure("sql!, tagged text cached per call site", || {
        black_box(sql!(SQL));
    });
    measure("tag_sql + caller_comment!, run-time SQL", || {
        black_box(tag_sql(black_box(SQL), &caller_comment!()));
    });
    RequestKeys::new("GET", Some("/users/{id}")).sync_scope(|| {
        measure("sql!, in a request", || {
            black_box(sql!(SQL));
        });
    });
}

fn main() {
    load_user();
}
