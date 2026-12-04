//! Tags tokio-postgres statements with a SQLCommenter comment naming the file and function
//! that issued them.
//!
//! tokio-postgres has no hook that sees a statement before it is sent, and its
//! `GenericClient` and `ToStatement` traits are sealed, so the tag is added where the SQL is
//! written: [`sql!`] returns the statement text with the comment already appended. That text
//! goes to any method that takes SQL, on a `Client`, a `Transaction`, a deadpool-postgres or
//! bb8-postgres pooled connection, or deadpool's `prepare_cached`.

/// The `db_driver` value every comment carries.
pub const DB_DRIVER: &str = "tokio-postgres";

/// The comment for this call site: `/*db_driver='tokio-postgres',file='…',func_name='…'*/`,
/// plus `method` and `route` when a request is in scope (see `sqlcommenter-axum` and
/// `sqlcommenter-actix-web`).
///
/// The call site's part is built once and cached, and returned borrowed outside a request;
/// the request's keys are added to an owned copy. Use it with [`tag_sql`] for SQL built at
/// run time.
#[macro_export]
macro_rules! caller_comment {
    () => {
        $crate::__private::sqlcommenter_core::with_request(
            $crate::__private::sqlcommenter_core::caller_comment!($crate::DB_DRIVER),
        )
    };
}

/// The statement text with this call site's comment appended.
///
/// ```no_run
/// # async fn load_user(client: &tokio_postgres::Client) -> Result<(), tokio_postgres::Error> {
/// use sqlcommenter_tokio_postgres::sql;
/// let row = client
///     .query_one(sql!("select name from users where id = $1"), &[&1_i32])
///     .await?;
/// # Ok(()) }
/// ```
///
/// The argument must be a constant: a literal, a `const` item or `concat!(…)`. The tagged
/// text is built on the first call and reused, so a value that could differ between calls
/// is refused at compile time:
///
/// ```compile_fail
/// # use sqlcommenter_tokio_postgres::sql;
/// let table = String::from("users");
/// let text = format!("select * from {table}");
/// let _ = sql!(&text);
/// ```
///
/// During a request the text also carries the request's `method` and `route`, so it is built
/// per call: the result borrows a temporary and lives until the end of the statement or `let`
/// that uses it. It can't be returned from a function or kept in a `&'static str`.
///
/// For SQL built at run time, use `tag_sql(&text, &caller_comment!())`.
#[macro_export]
macro_rules! sql {
    ($sql:expr $(,)?) => {
        &*{
            // A const item only accepts a value known at compile time, which is what makes
            // caching the tagged text per call site correct.
            const __SQLCOMMENTER_SQL: &str = $sql;
            static TAGGED: ::std::sync::OnceLock<::std::string::String> =
                ::std::sync::OnceLock::new();
            let comment = $crate::__private::sqlcommenter_core::caller_comment!($crate::DB_DRIVER);
            $crate::__private::with_request(
                __SQLCOMMENTER_SQL,
                comment,
                TAGGED.get_or_init(|| $crate::tag_sql(__SQLCOMMENTER_SQL, comment)),
            )
        }
    };
}

/// `sql` with `comment` appended before any trailing `;`, or unchanged when it already ends
/// with a comment.
///
/// ```no_run
/// # async fn count(client: &tokio_postgres::Client, table: &str) -> Result<(), tokio_postgres::Error> {
/// use sqlcommenter_tokio_postgres::{caller_comment, tag_sql};
/// let text = format!("select count(*) from {table}");
/// let rows = client.query(&tag_sql(&text, &caller_comment!()), &[]).await?;
/// # Ok(()) }
/// ```
pub fn tag_sql(sql: &str, comment: &str) -> String {
    sqlcommenter_core::tag_sql(sql, comment).into_owned()
}

#[doc(hidden)]
pub mod __private {
    use std::borrow::Cow;

    pub use sqlcommenter_core;

    /// The call site's cached `tagged` text outside a request; during one, `sql` tagged with
    /// the call site's comment plus the request's keys.
    pub fn with_request(
        sql: &'static str,
        comment: &'static str,
        tagged: &'static str,
    ) -> Cow<'static, str> {
        match sqlcommenter_core::with_request(comment) {
            Cow::Borrowed(_) => Cow::Borrowed(tagged),
            Cow::Owned(comment) => Cow::Owned(crate::tag_sql(sql, &comment)),
        }
    }
}
