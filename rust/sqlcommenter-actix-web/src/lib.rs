//! An actix-web middleware that puts the request's route pattern and method in scope, so the
//! statements its handler sends through the Rust SQLCommenter integrations carry `method` and
//! `route` after `func_name`.
//!
//! ```no_run
//! use actix_web::{App, web};
//! use sqlcommenter_actix_web::SqlCommenter;
//!
//! # async fn show_user() -> &'static str { "" }
//! let app = App::new()
//!     .wrap(SqlCommenter)
//!     .route("/users/{id}", web::get().to(show_user));
//! ```
//!
//! The route is [`ServiceRequest::match_pattern`]. Around the whole `App` or a scope, the
//! middleware runs before routing, where actix matches the path against the resource map
//! without guards: two resources whose paths overlap and that only a guard tells apart both
//! report the pattern registered first. Wrap each of those resources instead; there the
//! middleware runs after routing. A request no resource matched (the default service) sends
//! its method alone.
//!
//! `web::block` runs its closure on another thread, outside the scope: wrap it with
//! [`carry_fn`] to keep the route.

use actix_web::dev::{Service, ServiceRequest, Transform, forward_ready};
use std::future::{Ready, ready};

pub use sqlcommenter_core::request::{RequestKeys, Scoped, carry, carry_fn};

/// The middleware: `App::new().wrap(SqlCommenter)`.
#[derive(Clone, Copy, Debug, Default)]
pub struct SqlCommenter;

impl<S> Transform<S, ServiceRequest> for SqlCommenter
where
    S: Service<ServiceRequest>,
{
    type Response = S::Response;
    type Error = S::Error;
    type Transform = SqlCommenterMiddleware<S>;
    type InitError = ();
    type Future = Ready<Result<Self::Transform, Self::InitError>>;

    fn new_transform(&self, service: S) -> Self::Future {
        ready(Ok(SqlCommenterMiddleware { service }))
    }
}

/// Runs the inner service with the request's [`RequestKeys`] in scope.
#[derive(Debug)]
pub struct SqlCommenterMiddleware<S> {
    service: S,
}

impl<S> Service<ServiceRequest> for SqlCommenterMiddleware<S>
where
    S: Service<ServiceRequest>,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = Scoped<S::Future>;

    forward_ready!(service);

    fn call(&self, request: ServiceRequest) -> Self::Future {
        let route = request.match_pattern();
        let keys = RequestKeys::new(request.method().as_str(), route.as_deref());
        // Extractors and handlers can run before the future is first polled, so `call` runs
        // in scope too.
        let future = keys.clone().sync_scope(|| self.service.call(request));
        keys.scope(future)
    }
}
