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

/// The comment for this call site: `/*db_driver='tokio-postgres',file='…',func_name='…'*/`.
///
/// Built once per call site and cached, so every call from the same place returns the same
/// `&'static str`. Use it with [`tag_sql`] for SQL built at run time.
#[macro_export]
macro_rules! caller_comment {
    () => {
        $crate::__private::sqlcommenter_core::caller_comment!($crate::DB_DRIVER)
    };
}

/// The statement text with this call site's comment appended, as a `&'static str`.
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
/// For SQL built at run time, use `tag_sql(&text, caller_comment!())`.
#[macro_export]
macro_rules! sql {
    ($sql:expr $(,)?) => {{
        // A const item only accepts a value known at compile time, which is what makes
        // caching the tagged text per call site correct.
        const __SQLCOMMENTER_SQL: &str = $sql;
        static TAGGED: ::std::sync::OnceLock<::std::string::String> = ::std::sync::OnceLock::new();
        TAGGED
            .get_or_init(|| $crate::tag_sql(__SQLCOMMENTER_SQL, $crate::caller_comment!()))
            .as_str()
    }};
}

/// `sql` with `comment` appended before any trailing `;`, or unchanged when it already ends
/// with a comment.
///
/// ```no_run
/// # async fn count(client: &tokio_postgres::Client, table: &str) -> Result<(), tokio_postgres::Error> {
/// use sqlcommenter_tokio_postgres::{caller_comment, tag_sql};
/// let text = format!("select count(*) from {table}");
/// let rows = client.query(&tag_sql(&text, caller_comment!()), &[]).await?;
/// # Ok(()) }
/// ```
pub fn tag_sql(sql: &str, comment: &str) -> String {
    sqlcommenter_core::tag_sql(sql, comment).into_owned()
}

#[doc(hidden)]
pub mod __private {
    pub use sqlcommenter_core;
}
