//! Tags sqlx queries with a SQLCommenter comment naming the file and function that issued them.

mod caller;
mod executor;
mod serialize;

pub use executor::{Tagged, tag_sql};

/// The `db_driver` value every comment carries.
pub const DB_DRIVER: &str = "sqlx";

/// The comment for this call site: `/*db_driver='sqlx',file='…',func_name='…'*/`.
///
/// `file` is `file!():line!():column!()` of the macro call. `func_name` is the function
/// that contains the call (see the crate README for the format). The comment is built once
/// per call site and cached in a static, so every call from the same place returns the
/// same `&'static str`.
#[macro_export]
macro_rules! caller_comment {
    () => {{
        fn __sqlcommenter_caller() {}
        static COMMENT: ::std::sync::OnceLock<::std::string::String> = ::std::sync::OnceLock::new();
        COMMENT
            .get_or_init(|| {
                $crate::__private::build_comment(
                    $crate::__private::type_name_of(__sqlcommenter_caller),
                    ::std::module_path!(),
                    ::std::file!(),
                    ::std::line!(),
                    ::std::column!(),
                )
            })
            .as_str()
    }};
}

/// Wraps an executor so every statement it runs carries this call site's comment.
///
/// ```no_run
/// # async fn load_user(pool: &sqlx::PgPool) -> Result<(), sqlx::Error> {
/// use sqlcommenter_sqlx::tag;
/// let row = sqlx::query("select id from users where id = $1")
///     .bind(1_i64)
///     .fetch_one(tag!(pool))
///     .await?;
/// # Ok(()) }
/// ```
///
/// Works with `&Pool<Postgres>`, `&mut PgConnection` and a transaction (`tag!(&mut *tx)`).
#[macro_export]
macro_rules! tag {
    ($executor:expr) => {
        $crate::Tagged::new($executor, $crate::caller_comment!())
    };
}

#[doc(hidden)]
pub mod __private {
    pub use crate::caller::type_name_of;

    /// Builds a call site's comment from what `caller_comment!` captured there.
    pub fn build_comment(
        helper_type_name: &str,
        module_path: &str,
        file: &str,
        line: u32,
        column: u32,
    ) -> String {
        crate::serialize::serialize_comment(
            crate::DB_DRIVER,
            &format!("{file}:{line}:{column}"),
            &crate::caller::func_name(helper_type_name, module_path),
        )
    }
}
