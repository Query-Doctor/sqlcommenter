//! Tags sea-orm queries with a SQLCommenter comment naming the file and function that issued them.

mod connection;

pub use connection::{Tagged, TaggedTransaction};

/// The `db_driver` value every comment carries.
pub const DB_DRIVER: &str = "sea-orm";

/// Wraps a connection so every statement sent through it carries this call site's comment.
///
/// ```no_run
/// # use sea_orm::{DatabaseConnection, DbErr, Statement, ConnectionTrait, DbBackend};
/// # async fn load_user(db: &DatabaseConnection) -> Result<(), DbErr> {
/// use sqlcommenter_sea_orm::tag;
/// let row = tag!(db)
///     .query_one_raw(Statement::from_string(DbBackend::Postgres, "select 1"))
///     .await?;
/// # Ok(()) }
/// ```
///
/// When a request is in scope (see `sqlcommenter-axum` and `sqlcommenter-actix-web`), the
/// comment also carries its `method` and `route`, read when `tag!` runs.
///
/// Expands to `&Tagged`, since sea-orm takes `&impl ConnectionTrait`: write
/// `Entity::find().one(tag!(db))`. It works with a `&DatabaseConnection`, a
/// `&DatabaseTransaction`, or anything else implementing `ConnectionTrait`.
#[macro_export]
macro_rules! tag {
    ($conn:expr) => {
        &$crate::Tagged::new(
            $conn,
            $crate::__private::with_request($crate::__private::caller_comment!($crate::DB_DRIVER)),
        )
    };
}

#[doc(hidden)]
pub mod __private {
    pub use sqlcommenter_core::{caller_comment, with_request};
}
