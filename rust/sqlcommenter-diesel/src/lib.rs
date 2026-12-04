//! Tags diesel and diesel-async queries with a SQLCommenter comment naming the file and
//! function that issued them.
//!
//! diesel caches a prepared statement per query *type* (`QueryId`), not per SQL text, so a
//! comment added under the cache would be sent by every later call site that builds the same
//! query shape. [`tag!`] instead puts the call site into the query's type: it declares a unit
//! struct where it is written, and [`Tagged`] folds that struct into its `QueryId`. Each call
//! site gets its own cache entry and keeps diesel's prepared-statement reuse.

use std::marker::PhantomData;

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
#[macro_export]
macro_rules! tag {
    ($query:expr) => {{
        // One type per call site: it becomes part of the query's prepared-statement cache key.
        struct __SqlcommenterCallSite;
        $crate::Tagged::<_, __SqlcommenterCallSite>::new(
            $query,
            $crate::__private::sqlcommenter_core::caller_comment!($crate::DB_DRIVER),
        )
    }};
}

/// A query whose SQL ends with a call site's comment. Build it with [`tag!`].
///
/// `S` is a type unique to the call site, so two call sites never share a `QueryId`.
pub struct Tagged<Q, S> {
    inner: Q,
    comment: &'static str,
    site: PhantomData<fn() -> S>,
}

impl<Q, S> Tagged<Q, S> {
    pub fn new(inner: Q, comment: &'static str) -> Self {
        Self {
            inner,
            comment,
            site: PhantomData,
        }
    }

    pub fn comment(&self) -> &'static str {
        self.comment
    }

    fn map<R>(self, f: impl FnOnce(Q) -> R) -> Tagged<R, S> {
        Tagged::new(f(self.inner), self.comment)
    }
}

impl<Q, S> std::fmt::Debug for Tagged<Q, S> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Tagged")
            .field("comment", &self.comment)
            .finish_non_exhaustive()
    }
}

impl<DB, Q, S> QueryFragment<DB> for Tagged<Q, S>
where
    DB: Backend,
    DB::QueryBuilder: Default,
    Q: QueryFragment<DB>,
{
    /// Reached only when the tagged query is nested in another fragment: appends the
    /// comment without looking at the SQL before it.
    fn walk_ast<'b>(&'b self, mut pass: AstPass<'_, 'b, DB>) -> QueryResult<()> {
        self.inner.walk_ast(pass.reborrow())?;
        pass.push_sql(self.comment);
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
        out.push_sql(&sqlcommenter_core::tag_sql(&inner.finish(), self.comment));
        Ok(())
    }
}

impl<Q: QueryId, S: 'static> QueryId for Tagged<Q, S> {
    type QueryId = Tagged<Q::QueryId, S>;

    // A query without a static id is cached by its SQL text, which includes the comment.
    const HAS_STATIC_QUERY_ID: bool = Q::HAS_STATIC_QUERY_ID;
    const IS_WINDOW_FUNCTION: bool = Q::IS_WINDOW_FUNCTION;
}

impl<Q: AsQuery, S> AsQuery for Tagged<Q, S> {
    type SqlType = Q::SqlType;
    type Query = TaggedQuery<Q::Query, S>;

    fn as_query(self) -> Self::Query {
        TaggedQuery(self.map(AsQuery::as_query))
    }
}

impl<Q: LimitDsl, S> LimitDsl for Tagged<Q, S> {
    type Output = Tagged<Q::Output, S>;

    fn limit(self, limit: i64) -> Self::Output {
        self.map(|inner| inner.limit(limit))
    }
}

impl<Q, S> RunQueryDslSupport for Tagged<Q, S> {}

/// A [`Tagged`] query that returns rows: what `load`, `get_result` and `first` run.
///
/// It is separate from `Tagged` because diesel implements `AsQuery` for every `Query`, and
/// `Tagged` needs its own `AsQuery` to tag statements such as a bare table or an `INSERT`
/// that become a query only through `as_query`.
pub struct TaggedQuery<Q, S>(Tagged<Q, S>);

impl<Q, S> std::fmt::Debug for TaggedQuery<Q, S> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(f)
    }
}

impl<DB, Q, S> QueryFragment<DB> for TaggedQuery<Q, S>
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

impl<Q: QueryId, S: 'static> QueryId for TaggedQuery<Q, S> {
    type QueryId = Tagged<Q::QueryId, S>;

    const HAS_STATIC_QUERY_ID: bool = Q::HAS_STATIC_QUERY_ID;
    const IS_WINDOW_FUNCTION: bool = Q::IS_WINDOW_FUNCTION;
}

impl<Q: Query, S> Query for TaggedQuery<Q, S> {
    type SqlType = Q::SqlType;
}

impl<Q, S> RunQueryDslSupport for TaggedQuery<Q, S> {}

#[doc(hidden)]
pub mod __private {
    pub use sqlcommenter_core;
}
