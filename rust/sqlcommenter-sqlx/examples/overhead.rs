//! Per-query cost of tagging, without a database: `cargo run --release --example overhead`.
//!
//! The call site's file, line and function are known at compile time, so "finding the
//! caller" costs nothing at run time. What remains is building the comment (once per call
//! site with the static cache, every call without it) and appending it to the SQL text.
//! During a request, the request's keys are added to a copy of the cached comment.

use std::hint::black_box;
use std::time::Instant;

use sqlcommenter_axum::RequestKeys;
use sqlcommenter_sqlx::{__private, caller_comment, tag_sql};
use sqlx::SqlStr;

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
    measure("comment, rebuilt every call (no cache)", || {
        fn __sqlcommenter_caller() {}
        black_box(__private::build_comment(
            __private::type_name_of(__sqlcommenter_caller),
            module_path!(),
            file!(),
            line!(),
            column!(),
        ));
    });
    measure("comment, cached per call site (caller_comment!)", || {
        black_box(caller_comment!());
    });
    let comment = caller_comment!();
    measure("append comment to the SQL text (tag_sql)", || {
        black_box(tag_sql(black_box(SqlStr::from_static(SQL)), &comment));
    });
    measure("request keys, built once per request", || {
        black_box(RequestKeys::new(
            black_box("GET"),
            Some(black_box("/users/{id}")),
        ));
    });
    RequestKeys::new("GET", Some("/users/{id}")).sync_scope(|| {
        measure("comment, in a request (caller_comment!)", || {
            black_box(caller_comment!());
        });
    });
}

fn main() {
    load_user();
}
