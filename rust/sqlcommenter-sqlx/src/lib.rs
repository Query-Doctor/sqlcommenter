//! Tags sqlx queries with a SQLCommenter comment naming the file and function that issued them.

mod executor;

pub use executor::{Tagged, tag_sql};

/// The `db_driver` value every comment carries.
pub const DB_DRIVER: &str = "sqlx";

/// The comment for this call site: `/*db_driver='sqlx',file='…',func_name='…'*/`, plus
/// `method` and `route` when a request is in scope (see `sqlcommenter-axum` and
/// `sqlcommenter-actix-web`).
///
/// `file` is `file!():line!():column!()` of the macro call. `func_name` is the function
/// that contains the call (see the crate README for the format). The call site's part is
/// built once and cached in a static, and returned borrowed outside a request; the request's
/// keys are added to an owned copy of it.
#[macro_export]
macro_rules! caller_comment {
    () => {
        $crate::__private::sqlcommenter_core::with_request(
            $crate::__private::sqlcommenter_core::caller_comment!($crate::DB_DRIVER),
        )
    };
}

/// Wraps an executor so every statement it runs carries this call site's comment, with the
/// `method` and `route` of the request in scope when `tag!` is evaluated.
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
    pub use sqlcommenter_core;
    pub use sqlcommenter_core::type_name_of;

    /// Builds a call site's comment from what `caller_comment!` captured there.
    pub fn build_comment(
        helper_type_name: &str,
        module_path: &str,
        file: &str,
        line: u32,
        column: u32,
    ) -> String {
        sqlcommenter_core::build_comment(
            crate::DB_DRIVER,
            helper_type_name,
            module_path,
            file,
            line,
            column,
        )
    }
}
