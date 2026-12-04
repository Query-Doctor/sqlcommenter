//! The HTTP request a statement is sent for: its method and route pattern, held in a tokio
//! task-local for as long as the request's future runs.
//!
//! The axum and actix-web middleware crates open the scope; [`with_request`](crate::with_request)
//! reads it when a call site's comment is used. A task-local is not inherited: work started
//! with `tokio::spawn`, `spawn_blocking` or actix's `web::block` runs outside the scope and
//! sends no `method` or `route` unless it is wrapped with [`carry`] or [`carry_fn`].

use std::future::Future;
use std::sync::Arc;

use crate::serialize::serialize_pair;

tokio::task_local! {
    static REQUEST: Option<RequestKeys>;
}

/// A future running inside a request scope: what [`RequestKeys::scope`] and [`carry`] return.
pub type Scoped<F> = tokio::task::futures::TaskLocalFuture<Option<RequestKeys>, F>;

/// The methods RFC 9110 defines, plus `PATCH`. Any other token is left out, because a route
/// that accepts every method would otherwise let a client choose the statement text.
const METHODS: [&str; 9] = [
    "GET", "HEAD", "POST", "PUT", "DELETE", "CONNECT", "OPTIONS", "TRACE", "PATCH",
];

/// The `method` and `route` keys of one request.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RequestKeys {
    /// `,method='…',route='…'`, serialized once per request: what goes between a call site's
    /// `func_name` and the closing `*/`. Both keys sort after `func_name`.
    pairs: Arc<str>,
}

impl RequestKeys {
    /// `method` is sent only when it is a standard HTTP method, `route` only when the
    /// framework matched one. `route` must be the pattern (`/users/{id}`), never the path:
    /// every distinct value becomes a distinct statement text.
    pub fn new(method: &str, route: Option<&str>) -> Self {
        let mut pairs = String::new();
        if let Some(method) = METHODS.iter().find(|m| **m == method) {
            pairs.push(',');
            pairs.push_str(&serialize_pair("method", method));
        }
        if let Some(route) = route.filter(|r| !r.is_empty()) {
            pairs.push(',');
            pairs.push_str(&serialize_pair("route", route));
        }
        Self {
            pairs: pairs.into(),
        }
    }

    /// The request in scope on this task, if any.
    pub fn current() -> Option<Self> {
        REQUEST.try_with(Clone::clone).ok().flatten()
    }

    /// Runs `future` with this request in scope.
    pub fn scope<F: Future>(self, future: F) -> Scoped<F> {
        REQUEST.scope(Some(self), future)
    }

    /// Runs `f` with this request in scope.
    pub fn sync_scope<R>(self, f: impl FnOnce() -> R) -> R {
        REQUEST.sync_scope(Some(self), f)
    }

    pub(crate) fn pairs(&self) -> &str {
        &self.pairs
    }
}

/// Runs `future` in the request scope of the code that calls `carry`, for work handed to
/// `tokio::spawn`: `tokio::spawn(carry(async move { … }))`. Outside a request it runs with
/// none.
pub fn carry<F: Future>(future: F) -> Scoped<F> {
    REQUEST.scope(RequestKeys::current(), future)
}

/// Wraps `f` so it runs in the request scope of the code that calls `carry_fn`, for work
/// handed to another thread: `spawn_blocking(carry_fn(move || …))`, `web::block(carry_fn(…))`.
pub fn carry_fn<R>(f: impl FnOnce() -> R) -> impl FnOnce() -> R {
    let keys = RequestKeys::current();
    move || REQUEST.sync_scope(keys, f)
}

/// The pairs of the request in scope, passed to `f`; `None` outside a request or when the
/// request has no keys to send.
pub(crate) fn with_pairs<R>(f: impl FnOnce(&str) -> R) -> Option<R> {
    REQUEST
        .try_with(|keys| {
            keys.as_ref()
                .map(RequestKeys::pairs)
                .filter(|p| !p.is_empty())
                .map(f)
        })
        .ok()
        .flatten()
}
