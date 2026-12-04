//! A `ConnectionTrait` that appends a call site's comment to every statement it sends.

use std::borrow::Cow;
use std::future::Future;
use std::pin::Pin;

use sea_orm::{
    AccessMode, ConnectionTrait, DbBackend, DbErr, ExecResult, IsolationLevel, QueryResult,
    Statement, TransactionError, TransactionOptions, TransactionSession, TransactionTrait,
};
use sqlcommenter_core::tag_sql;

fn tag_statement(mut stmt: Statement, comment: &str) -> Statement {
    if let Cow::Owned(sql) = tag_sql(&stmt.sql, comment) {
        stmt.sql = sql;
    }
    stmt
}

/// A borrowed connection whose statements end with `comment`. Build it with
/// [`tag!`](crate::tag).
///
/// Every query and mutation sea-orm builds reaches the connection as a [`Statement`]
/// through the `*_raw` methods, which is where the comment is appended. A transaction begun
/// from it is a [`TaggedTransaction`] carrying the same comment.
#[derive(Debug)]
pub struct Tagged<'c, C> {
    conn: &'c C,
    comment: Cow<'static, str>,
}

impl<'c, C> Tagged<'c, C> {
    pub fn new(conn: &'c C, comment: impl Into<Cow<'static, str>>) -> Self {
        Self {
            conn,
            comment: comment.into(),
        }
    }

    pub fn comment(&self) -> &str {
        &self.comment
    }
}

#[async_trait::async_trait]
impl<C: ConnectionTrait> ConnectionTrait for Tagged<'_, C> {
    fn get_database_backend(&self) -> DbBackend {
        self.conn.get_database_backend()
    }

    async fn execute_raw(&self, stmt: Statement) -> Result<ExecResult, DbErr> {
        self.conn
            .execute_raw(tag_statement(stmt, &self.comment))
            .await
    }

    async fn execute_unprepared(&self, sql: &str) -> Result<ExecResult, DbErr> {
        self.conn
            .execute_unprepared(&tag_sql(sql, &self.comment))
            .await
    }

    async fn query_one_raw(&self, stmt: Statement) -> Result<Option<QueryResult>, DbErr> {
        self.conn
            .query_one_raw(tag_statement(stmt, &self.comment))
            .await
    }

    async fn query_all_raw(&self, stmt: Statement) -> Result<Vec<QueryResult>, DbErr> {
        self.conn
            .query_all_raw(tag_statement(stmt, &self.comment))
            .await
    }

    fn support_returning(&self) -> bool {
        self.conn.support_returning()
    }

    fn is_mock_connection(&self) -> bool {
        self.conn.is_mock_connection()
    }
}

#[cfg(feature = "stream")]
impl<C: sea_orm::StreamTrait> sea_orm::StreamTrait for Tagged<'_, C> {
    type Stream<'a>
        = C::Stream<'a>
    where
        Self: 'a;

    fn get_database_backend(&self) -> DbBackend {
        sea_orm::StreamTrait::get_database_backend(self.conn)
    }

    fn stream_raw<'a>(
        &'a self,
        stmt: Statement,
    ) -> Pin<Box<dyn Future<Output = Result<Self::Stream<'a>, DbErr>> + 'a + Send>> {
        self.conn.stream_raw(tag_statement(stmt, &self.comment))
    }
}

/// Commits or rolls back on the callback's result, as sea-orm's own `transaction` does.
async fn run_in<Txn, F, T, E>(txn: Txn, callback: F) -> Result<T, TransactionError<E>>
where
    Txn: TransactionSession + Send + Sync,
    F: for<'t> FnOnce(&'t Txn) -> Pin<Box<dyn Future<Output = Result<T, E>> + Send + 't>> + Send,
    T: Send,
    E: std::fmt::Display + std::fmt::Debug + Send,
{
    let res = callback(&txn).await.map_err(TransactionError::Transaction);
    if res.is_ok() {
        txn.commit().await.map_err(TransactionError::Connection)?;
    } else {
        txn.rollback().await.map_err(TransactionError::Connection)?;
    }
    res
}

#[async_trait::async_trait]
impl<C: TransactionTrait> TransactionTrait for Tagged<'_, C> {
    type Transaction = TaggedTransaction<C::Transaction>;

    async fn begin(&self) -> Result<Self::Transaction, DbErr> {
        Ok(TaggedTransaction::new(
            self.conn.begin().await?,
            self.comment.clone(),
        ))
    }

    async fn begin_with_config(
        &self,
        isolation_level: Option<IsolationLevel>,
        access_mode: Option<AccessMode>,
    ) -> Result<Self::Transaction, DbErr> {
        let txn = self
            .conn
            .begin_with_config(isolation_level, access_mode)
            .await?;
        Ok(TaggedTransaction::new(txn, self.comment.clone()))
    }

    async fn begin_with_options(
        &self,
        options: TransactionOptions,
    ) -> Result<Self::Transaction, DbErr> {
        let txn = self.conn.begin_with_options(options).await?;
        Ok(TaggedTransaction::new(txn, self.comment.clone()))
    }

    async fn transaction<F, T, E>(&self, callback: F) -> Result<T, TransactionError<E>>
    where
        F: for<'t> FnOnce(
                &'t Self::Transaction,
            ) -> Pin<Box<dyn Future<Output = Result<T, E>> + Send + 't>>
            + Send,
        T: Send,
        E: std::fmt::Display + std::fmt::Debug + Send,
    {
        let txn = self.begin().await.map_err(TransactionError::Connection)?;
        run_in(txn, callback).await
    }

    async fn transaction_with_config<F, T, E>(
        &self,
        callback: F,
        isolation_level: Option<IsolationLevel>,
        access_mode: Option<AccessMode>,
    ) -> Result<T, TransactionError<E>>
    where
        F: for<'t> FnOnce(
                &'t Self::Transaction,
            ) -> Pin<Box<dyn Future<Output = Result<T, E>> + Send + 't>>
            + Send,
        T: Send,
        E: std::fmt::Display + std::fmt::Debug + Send,
    {
        let txn = self
            .begin_with_config(isolation_level, access_mode)
            .await
            .map_err(TransactionError::Connection)?;
        run_in(txn, callback).await
    }
}

/// A transaction begun from a [`Tagged`] connection. Its statements carry the comment of the
/// `tag!` that began it, unless they are sent through a `tag!` of their own, whose comment
/// is appended first and wins.
///
/// This is what tags the statements sea-orm sends inside a transaction it opens itself,
/// such as the nested `save`, `insert`, `update` and `delete` of the 2.0 entity format.
#[derive(Debug)]
pub struct TaggedTransaction<T> {
    inner: T,
    comment: Cow<'static, str>,
}

impl<T> TaggedTransaction<T> {
    pub fn new(inner: T, comment: impl Into<Cow<'static, str>>) -> Self {
        Self {
            inner,
            comment: comment.into(),
        }
    }

    pub fn comment(&self) -> &str {
        &self.comment
    }

    pub fn into_inner(self) -> T {
        self.inner
    }
}

#[async_trait::async_trait]
impl<T: ConnectionTrait + Send> ConnectionTrait for TaggedTransaction<T> {
    fn get_database_backend(&self) -> DbBackend {
        self.inner.get_database_backend()
    }

    async fn execute_raw(&self, stmt: Statement) -> Result<ExecResult, DbErr> {
        self.inner
            .execute_raw(tag_statement(stmt, &self.comment))
            .await
    }

    async fn execute_unprepared(&self, sql: &str) -> Result<ExecResult, DbErr> {
        self.inner
            .execute_unprepared(&tag_sql(sql, &self.comment))
            .await
    }

    async fn query_one_raw(&self, stmt: Statement) -> Result<Option<QueryResult>, DbErr> {
        self.inner
            .query_one_raw(tag_statement(stmt, &self.comment))
            .await
    }

    async fn query_all_raw(&self, stmt: Statement) -> Result<Vec<QueryResult>, DbErr> {
        self.inner
            .query_all_raw(tag_statement(stmt, &self.comment))
            .await
    }

    fn support_returning(&self) -> bool {
        self.inner.support_returning()
    }

    fn is_mock_connection(&self) -> bool {
        self.inner.is_mock_connection()
    }
}

#[cfg(feature = "stream")]
impl<T: sea_orm::StreamTrait> sea_orm::StreamTrait for TaggedTransaction<T> {
    type Stream<'a>
        = T::Stream<'a>
    where
        Self: 'a;

    fn get_database_backend(&self) -> DbBackend {
        sea_orm::StreamTrait::get_database_backend(&self.inner)
    }

    fn stream_raw<'a>(
        &'a self,
        stmt: Statement,
    ) -> Pin<Box<dyn Future<Output = Result<Self::Stream<'a>, DbErr>> + 'a + Send>> {
        self.inner.stream_raw(tag_statement(stmt, &self.comment))
    }
}

#[async_trait::async_trait]
impl<T: TransactionSession + Send> TransactionSession for TaggedTransaction<T> {
    async fn commit(self) -> Result<(), DbErr> {
        self.inner.commit().await
    }

    async fn rollback(self) -> Result<(), DbErr> {
        self.inner.rollback().await
    }
}

#[async_trait::async_trait]
impl<T> TransactionTrait for TaggedTransaction<T>
where
    T: ConnectionTrait + TransactionTrait<Transaction = T> + TransactionSession + Send,
{
    type Transaction = TaggedTransaction<T>;

    async fn begin(&self) -> Result<Self::Transaction, DbErr> {
        Ok(TaggedTransaction::new(
            self.inner.begin().await?,
            self.comment.clone(),
        ))
    }

    async fn begin_with_config(
        &self,
        isolation_level: Option<IsolationLevel>,
        access_mode: Option<AccessMode>,
    ) -> Result<Self::Transaction, DbErr> {
        let txn = self
            .inner
            .begin_with_config(isolation_level, access_mode)
            .await?;
        Ok(TaggedTransaction::new(txn, self.comment.clone()))
    }

    async fn begin_with_options(
        &self,
        options: TransactionOptions,
    ) -> Result<Self::Transaction, DbErr> {
        let txn = self.inner.begin_with_options(options).await?;
        Ok(TaggedTransaction::new(txn, self.comment.clone()))
    }

    async fn transaction<F, R, E>(&self, callback: F) -> Result<R, TransactionError<E>>
    where
        F: for<'t> FnOnce(
                &'t Self::Transaction,
            ) -> Pin<Box<dyn Future<Output = Result<R, E>> + Send + 't>>
            + Send,
        R: Send,
        E: std::fmt::Display + std::fmt::Debug + Send,
    {
        let txn = self.begin().await.map_err(TransactionError::Connection)?;
        run_in(txn, callback).await
    }

    async fn transaction_with_config<F, R, E>(
        &self,
        callback: F,
        isolation_level: Option<IsolationLevel>,
        access_mode: Option<AccessMode>,
    ) -> Result<R, TransactionError<E>>
    where
        F: for<'t> FnOnce(
                &'t Self::Transaction,
            ) -> Pin<Box<dyn Future<Output = Result<R, E>> + Send + 't>>
            + Send,
        R: Send,
        E: std::fmt::Display + std::fmt::Debug + Send,
    {
        let txn = self
            .begin_with_config(isolation_level, access_mode)
            .await
            .map_err(TransactionError::Connection)?;
        run_in(txn, callback).await
    }
}
