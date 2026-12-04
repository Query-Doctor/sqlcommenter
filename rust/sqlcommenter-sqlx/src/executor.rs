//! An `Executor` that appends a call site's comment to every statement it sends.

use std::borrow::Cow;

use futures_core::future::BoxFuture;
use futures_core::stream::BoxStream;
use sqlx::error::BoxDynError;
use sqlx::{
    AssertSqlSafe, Database, Describe, Either, Error, Execute, Executor, SqlSafeStr, SqlStr,
};

/// Wraps an executor (`&Pool<Postgres>`, `&mut PgConnection`, `&mut *transaction`) so each
/// statement it runs ends with `comment`. Build it with [`tag!`](crate::tag).
#[derive(Debug)]
pub struct Tagged<E> {
    inner: E,
    comment: Cow<'static, str>,
}

impl<E> Tagged<E> {
    pub fn new(inner: E, comment: impl Into<Cow<'static, str>>) -> Self {
        Self {
            inner,
            comment: comment.into(),
        }
    }

    pub fn comment(&self) -> &str {
        &self.comment
    }
}

/// Returns `sql` with `comment` appended, or unchanged when it already ends with a comment.
pub fn tag_sql(sql: SqlStr, comment: &str) -> SqlStr {
    match sqlcommenter_core::tag_sql(sql.as_str(), comment) {
        Cow::Borrowed(_) => sql,
        // The comment is built from the call site alone (file, line, function), never from
        // input, so the appended text adds nothing an attacker controls.
        Cow::Owned(tagged) => AssertSqlSafe(tagged).into_sql_str(),
    }
}

/// A query whose SQL text gets the comment; arguments, statement and persistence pass through.
struct TaggedQuery<Q> {
    inner: Q,
    comment: Cow<'static, str>,
}

impl<'q, DB: Database, Q: Execute<'q, DB>> Execute<'q, DB> for TaggedQuery<Q> {
    fn sql(self) -> SqlStr {
        tag_sql(self.inner.sql(), &self.comment)
    }

    fn statement(&self) -> Option<&DB::Statement> {
        self.inner.statement()
    }

    fn take_arguments(&mut self) -> Result<Option<DB::Arguments>, BoxDynError> {
        self.inner.take_arguments()
    }

    fn persistent(&self) -> bool {
        self.inner.persistent()
    }
}

impl<'c, E: Executor<'c>> Executor<'c> for Tagged<E> {
    type Database = E::Database;

    fn execute<'e, 'q: 'e, Q>(
        self,
        query: Q,
    ) -> BoxFuture<'e, Result<<Self::Database as Database>::QueryResult, Error>>
    where
        'c: 'e,
        Q: 'q + Execute<'q, Self::Database>,
    {
        self.inner.execute(TaggedQuery {
            inner: query,
            comment: self.comment,
        })
    }

    fn execute_many<'e, 'q: 'e, Q>(
        self,
        query: Q,
    ) -> BoxStream<'e, Result<<Self::Database as Database>::QueryResult, Error>>
    where
        'c: 'e,
        Q: 'q + Execute<'q, Self::Database>,
    {
        self.inner.execute_many(TaggedQuery {
            inner: query,
            comment: self.comment,
        })
    }

    fn fetch<'e, 'q: 'e, Q>(
        self,
        query: Q,
    ) -> BoxStream<'e, Result<<Self::Database as Database>::Row, Error>>
    where
        'c: 'e,
        Q: 'q + Execute<'q, Self::Database>,
    {
        self.inner.fetch(TaggedQuery {
            inner: query,
            comment: self.comment,
        })
    }

    fn fetch_many<'e, 'q: 'e, Q>(
        self,
        query: Q,
    ) -> BoxStream<
        'e,
        Result<
            Either<<Self::Database as Database>::QueryResult, <Self::Database as Database>::Row>,
            Error,
        >,
    >
    where
        'c: 'e,
        Q: 'q + Execute<'q, Self::Database>,
    {
        self.inner.fetch_many(TaggedQuery {
            inner: query,
            comment: self.comment,
        })
    }

    fn fetch_all<'e, 'q: 'e, Q>(
        self,
        query: Q,
    ) -> BoxFuture<'e, Result<Vec<<Self::Database as Database>::Row>, Error>>
    where
        'c: 'e,
        Q: 'q + Execute<'q, Self::Database>,
    {
        self.inner.fetch_all(TaggedQuery {
            inner: query,
            comment: self.comment,
        })
    }

    fn fetch_one<'e, 'q: 'e, Q>(
        self,
        query: Q,
    ) -> BoxFuture<'e, Result<<Self::Database as Database>::Row, Error>>
    where
        'c: 'e,
        Q: 'q + Execute<'q, Self::Database>,
    {
        self.inner.fetch_one(TaggedQuery {
            inner: query,
            comment: self.comment,
        })
    }

    fn fetch_optional<'e, 'q: 'e, Q>(
        self,
        query: Q,
    ) -> BoxFuture<'e, Result<Option<<Self::Database as Database>::Row>, Error>>
    where
        'c: 'e,
        Q: 'q + Execute<'q, Self::Database>,
    {
        self.inner.fetch_optional(TaggedQuery {
            inner: query,
            comment: self.comment,
        })
    }

    fn prepare_with<'e>(
        self,
        sql: SqlStr,
        parameters: &'e [<Self::Database as Database>::TypeInfo],
    ) -> BoxFuture<'e, Result<<Self::Database as Database>::Statement, Error>>
    where
        'c: 'e,
    {
        self.inner
            .prepare_with(tag_sql(sql, &self.comment), parameters)
    }

    // `describe` exists only with sqlx's `macros` feature, which this crate always enables
    // (see Cargo.toml).
    #[doc(hidden)]
    fn describe<'e>(self, sql: SqlStr) -> BoxFuture<'e, Result<Describe<Self::Database>, Error>>
    where
        'c: 'e,
    {
        self.inner.describe(tag_sql(sql, &self.comment))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TAG: &str = "/*db_driver='sqlx'*/";

    #[test]
    fn tags_before_a_trailing_semicolon() {
        assert_eq!(
            tag_sql(SqlStr::from_static("select 1 ;"), TAG).as_str(),
            "select 1/*db_driver='sqlx'*/;"
        );
    }

    #[test]
    fn leaves_a_statement_that_already_ends_with_a_comment() {
        let sql = "select 1 /*app='x'*/;";
        assert_eq!(tag_sql(SqlStr::from_static(sql), TAG).as_str(), sql);
    }
}
