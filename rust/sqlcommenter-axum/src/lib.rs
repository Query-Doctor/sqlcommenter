//! A tower layer that puts an axum request's route pattern and method in scope, so the
//! statements its handler sends through the Rust SQLCommenter integrations carry `method` and
//! `route` after `func_name`.
//!
//! ```no_run
//! use axum::{Router, routing::get};
//! use sqlcommenter_axum::SqlCommenterLayer;
//!
//! # async fn show_user() {}
//! let app: Router = Router::new()
//!     .route("/users/{id}", get(show_user))
//!     .layer(SqlCommenterLayer);
//! ```
//!
//! Add it with `Router::layer`, which runs after routing: the route comes from
//! [`MatchedPath`], which the router sets only for the layers it wraps itself. A request no
//! route matched (the fallback) sends its method alone.

use std::task::{Context, Poll};

use axum::extract::MatchedPath;
use axum::http::Request;
use tower_layer::Layer;
use tower_service::Service;

pub use sqlcommenter_core::request::{RequestKeys, Scoped, carry, carry_fn};

/// Wraps each route's service in a [`SqlCommenterService`].
#[derive(Clone, Copy, Debug, Default)]
pub struct SqlCommenterLayer;

impl<S> Layer<S> for SqlCommenterLayer {
    type Service = SqlCommenterService<S>;

    fn layer(&self, inner: S) -> Self::Service {
        SqlCommenterService { inner }
    }
}

/// Runs the inner service with the request's [`RequestKeys`] in scope.
#[derive(Clone, Debug)]
pub struct SqlCommenterService<S> {
    inner: S,
}

impl<S, B> Service<Request<B>> for SqlCommenterService<S>
where
    S: Service<Request<B>>,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = Scoped<S::Future>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, request: Request<B>) -> Self::Future {
        let route = request.extensions().get::<MatchedPath>();
        let keys = RequestKeys::new(request.method().as_str(), route.map(MatchedPath::as_str));
        // A handler can run code before its future is first polled, so `call` runs in scope too.
        let future = keys.clone().sync_scope(|| self.inner.call(request));
        keys.scope(future)
    }
}
