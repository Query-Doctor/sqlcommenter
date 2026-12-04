//! Tags diesel and diesel-async queries with a SQLCommenter comment naming the file and
//! function that issued them.
//!
//! diesel caches a prepared statement per query *type* (`QueryId`) when the type allows it,
//! so a comment added under that cache would be sent by every later call site, and every
//! later request, that builds the same query shape. [`Tagged`] reports no static `QueryId`,
//! which makes diesel key its cache by the SQL text instead: each call site and each route
//! gets its own prepared statement, and diesel renders the SQL on every execution to look
//! it up.

use std::borrow::Cow;

use diesel::backend::Backend;
use diesel::query_builder::{AsQuery, AstPass, Query, QueryBuilder, QueryFragment, QueryId};
use diesel::query_dsl::RunQueryDslSupport;
use diesel::query_dsl::methods::LimitDsl;
use diesel::result::QueryResult;

/// The `db_driver` value every comment carries.
pub const DB_DRIVER: &str = "diesel";

/// Wraps a diesel query so the SQL it sends ends with this call site's comment.
///
/// ```ignore
/// use diesel::prelude::*;
/// use sqlcommenter_diesel::tag;
///
/// fn load_user(conn: &mut PgConnection, id: i32) -> QueryResult<String> {
///     tag!(users::table.find(id).select(users::name)).first(conn)
/// }
/// ```
///
/// Works with anything diesel can run: select statements, tables, `insert_into`, `update`,
/// `delete`, `sql_query`; with `load`, `get_result(s)`, `first` and `execute`; through
/// `diesel::RunQueryDsl` or `diesel_async::RunQueryDsl`. Write it around the whole query,
/// last: no query builder method other than `limit` is available on the result.
///
/// When a request is in scope (see `sqlcommenter-axum` and `sqlcommenter-actix-web`), the
/// comment also carries its `method` and `route`, read when `tag!` runs.
#[macro_export]
macro_rules! tag {
    ($query:expr) => {
        $crate::Tagged::new(
            $query,
            $crate::__private::sqlcommenter_core::with_request(
                $crate::__private::sqlcommenter_core::caller_comment!($crate::DB_DRIVER),
            ),
        )
    };
}

/// A query whose SQL ends with a call site's comment. Build it with [`tag!`].
pub struct Tagged<Q> {
    inner: Q,
    comment: Cow<'static, str>,
}

impl<Q> Tagged<Q> {
    pub fn new(inner: Q, comment: impl Into<Cow<'static, str>>) -> Self {
        Self {
            inner,
            comment: comment.into(),
        }
    }

    pub fn comment(&self) -> &str {
        &self.comment
    }

    fn map<R>(self, f: impl FnOnce(Q) -> R) -> Tagged<R> {
        Tagged::new(f(self.inner), self.comment)
    }
}

impl<Q> std::fmt::Debug for Tagged<Q> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Tagged")
            .field("comment", &self.comment)
            .finish_non_exhaustive()
    }
}

impl<DB, Q> QueryFragment<DB> for Tagged<Q>
where
    DB: Backend,
    DB::QueryBuilder: Default,
    Q: QueryFragment<DB>,
{
    /// Reached only when the tagged query is nested in another fragment: appends the
    /// comment without looking at the SQL before it.
    fn walk_ast<'b>(&'b self, mut pass: AstPass<'_, 'b, DB>) -> QueryResult<()> {
        self.inner.walk_ast(pass.reborrow())?;
        pass.push_sql(&self.comment);
        Ok(())
    }

    // diesel renders a statement it sends by calling `to_sql` with a fresh builder
    // (`StatementCacheKey`, diesel-async's `AsyncPgConnection`, `debug_query`). Rendering the
    // inner query to text first is the only way to see a trailing `;` or comment, which only
    // `sql_query` text can have. `to_sql` is a hidden trait method, outside diesel's semver
    // promise; if diesel stopped calling it, `walk_ast` above still appends the comment.
    fn to_sql(&self, out: &mut DB::QueryBuilder, backend: &DB) -> QueryResult<()> {
        let mut inner = DB::QueryBuilder::default();
        self.inner.to_sql(&mut inner, backend)?;
        out.push_sql(&sqlcommenter_core::tag_sql(&inner.finish(), &self.comment));
        Ok(())
    }
}

// diesel caches a query without a static id by its SQL text, which includes the comment. The
// id has to be off for every tagged query, not only those sent during a request: diesel reads
// it from a type, and wrappers such as `&T` and `Box<T>` take the const, not `query_id()`.
impl<Q: QueryId> QueryId for Tagged<Q> {
    type QueryId = ();

    const HAS_STATIC_QUERY_ID: bool = false;
    const IS_WINDOW_FUNCTION: bool = Q::IS_WINDOW_FUNCTION;
}

impl<Q: AsQuery> AsQuery for Tagged<Q> {
    type SqlType = Q::SqlType;
    type Query = TaggedQuery<Q::Query>;

    fn as_query(self) -> Self::Query {
        TaggedQuery(self.map(AsQuery::as_query))
    }
}

impl<Q: LimitDsl> LimitDsl for Tagged<Q> {
    type Output = Tagged<Q::Output>;

    fn limit(self, limit: i64) -> Self::Output {
        self.map(|inner| inner.limit(limit))
    }
}

impl<Q> RunQueryDslSupport for Tagged<Q> {}

/// A [`Tagged`] query that returns rows: what `load`, `get_result` and `first` run.
///
/// It is separate from `Tagged` because diesel implements `AsQuery` for every `Query`, and
/// `Tagged` needs its own `AsQuery` to tag statements such as a bare table or an `INSERT`
/// that become a query only through `as_query`.
pub struct TaggedQuery<Q>(Tagged<Q>);

impl<Q> std::fmt::Debug for TaggedQuery<Q> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(f)
    }
}

impl<DB, Q> QueryFragment<DB> for TaggedQuery<Q>
where
    DB: Backend,
    DB::QueryBuilder: Default,
    Q: QueryFragment<DB>,
{
    fn walk_ast<'b>(&'b self, pass: AstPass<'_, 'b, DB>) -> QueryResult<()> {
        self.0.walk_ast(pass)
    }

    fn to_sql(&self, out: &mut DB::QueryBuilder, backend: &DB) -> QueryResult<()> {
        self.0.to_sql(out, backend)
    }
}

impl<Q: QueryId> QueryId for TaggedQuery<Q> {
    type QueryId = ();

    const HAS_STATIC_QUERY_ID: bool = false;
    const IS_WINDOW_FUNCTION: bool = Q::IS_WINDOW_FUNCTION;
}

impl<Q: Query> Query for TaggedQuery<Q> {
    type SqlType = Q::SqlType;
}

impl<Q> RunQueryDslSupport for TaggedQuery<Q> {}

#[doc(hidden)]
pub mod __private {
    pub use sqlcommenter_core;
}
