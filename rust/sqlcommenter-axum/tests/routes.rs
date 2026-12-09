//! Real axum routers, with handlers that return the comment a query would carry.

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request};
use axum::middleware::from_fn;
use axum::response::Response;
use axum::routing::{get, post};
use sqlcommenter_axum::{SqlCommenterLayer, carry, carry_fn};
use sqlcommenter_core::with_request;
use tower::{Layer, ServiceExt};

const COMMENT: &str = "/*func_name='f'*/";

async fn comment() -> String {
    with_request(COMMENT).into_owned()
}

async fn send(
    app: impl tower::Service<
        Request<Body>,
        Response = axum::response::Response,
        Error = std::convert::Infallible,
    >,
    method: Method,
    uri: &str,
) -> String {
    let response = app
        .oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    String::from_utf8(body.to_vec()).unwrap()
}

fn app() -> Router {
    Router::new()
        .route("/users/{id}", get(comment).post(comment))
        .nest("/api", Router::new().route("/orders/{id}", get(comment)))
        .fallback(comment)
        .layer(SqlCommenterLayer)
}

#[tokio::test]
async fn a_handler_sees_the_route_pattern_and_method() {
    assert_eq!(
        send(app(), Method::GET, "/users/42").await,
        "/*func_name='f',method='GET',route='%2Fusers%2F%7Bid%7D'*/"
    );
    assert_eq!(
        send(app(), Method::POST, "/users/7").await,
        "/*func_name='f',method='POST',route='%2Fusers%2F%7Bid%7D'*/"
    );
}

#[tokio::test]
async fn a_nested_router_gives_the_full_pattern() {
    assert_eq!(
        send(app(), Method::GET, "/api/orders/9").await,
        "/*func_name='f',method='GET',route='%2Fapi%2Forders%2F%7Bid%7D'*/"
    );
}

#[tokio::test]
async fn the_fallback_sends_the_method_alone_never_the_path() {
    const UNMATCHED: &str = "/reset-password/abc123?token=s3cret";
    let nested_fallback = Router::new()
        .nest(
            "/api",
            Router::new()
                .route("/orders/{id}", get(comment))
                .fallback(comment),
        )
        .layer(SqlCommenterLayer);
    for (app, uri) in [
        (app(), UNMATCHED.to_owned()),
        (nested_fallback, format!("/api{UNMATCHED}")),
    ] {
        let sent = send(app, Method::GET, &uri).await;
        assert_eq!(sent, "/*func_name='f',method='GET'*/", "{uri}");
        assert!(!sent.contains("abc123") && !sent.contains("s3cret"));
    }
}

/// The comment a query sent from middleware would carry, returned in a response header.
async fn session(request: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let sent = with_request(COMMENT).into_owned();
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert("x-session", sent.parse().unwrap());
    response
}

async fn session_and_handler(app: Router, uri: &str) -> (String, String) {
    let response = app
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let session = response.headers()["x-session"].to_str().unwrap().to_owned();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    (session, String::from_utf8(body.to_vec()).unwrap())
}

#[tokio::test]
async fn middleware_added_before_the_layer_sees_the_route_and_after_it_nothing() {
    let routes = || {
        Router::new()
            .route("/users/{id}", get(comment))
            .fallback(comment)
    };
    let inside = || routes().layer(from_fn(session)).layer(SqlCommenterLayer);
    let outside = routes().layer(SqlCommenterLayer).layer(from_fn(session));
    let users = "/*func_name='f',method='GET',route='%2Fusers%2F%7Bid%7D'*/";
    assert_eq!(
        session_and_handler(inside(), "/users/1").await,
        (users.to_owned(), users.to_owned())
    );
    let unmatched = "/*func_name='f',method='GET'*/";
    assert_eq!(
        session_and_handler(inside(), "/reset-password/abc123?token=s3cret").await,
        (unmatched.to_owned(), unmatched.to_owned())
    );
    // A layer added after `SqlCommenterLayer` wraps it, so it runs outside the request scope.
    assert_eq!(
        session_and_handler(outside, "/users/1").await,
        (COMMENT.to_owned(), users.to_owned())
    );
}

#[tokio::test]
async fn nest_gives_the_full_pattern_wherever_the_layer_is() {
    let orders = || Router::new().route("/orders/{id}", get(comment));
    let outer = Router::new()
        .nest("/t/{tenant}", orders())
        .layer(SqlCommenterLayer);
    let inner = Router::new().nest("/t/{tenant}", orders().layer(SqlCommenterLayer));
    for app in [outer, inner] {
        assert_eq!(
            send(app, Method::GET, "/t/acme/orders/9").await,
            "/*func_name='f',method='GET',route='%2Ft%2F%7Btenant%7D%2Forders%2F%7Bid%7D'*/"
        );
    }
}

// A router passed to `nest_service` or `fallback_service` sets `MatchedPath` itself, after an
// outer layer has run: only a layer on that router sees the route.
#[tokio::test]
async fn under_nest_service_only_a_layer_on_the_nested_router_sees_the_route() {
    let orders = || Router::new().route("/orders/{id}", get(comment));
    let method_alone = "/*func_name='f',method='GET'*/";
    let cases = [
        (
            Router::new()
                .nest_service("/api", orders())
                .layer(SqlCommenterLayer),
            "/api/orders/9",
            method_alone,
        ),
        (
            Router::new().nest_service("/api", orders().layer(SqlCommenterLayer)),
            "/api/orders/9",
            "/*func_name='f',method='GET',route='%2Fapi%2Forders%2F%7Bid%7D'*/",
        ),
        (
            Router::new()
                .fallback_service(orders())
                .layer(SqlCommenterLayer),
            "/orders/9",
            method_alone,
        ),
        (
            Router::new().fallback_service(orders().layer(SqlCommenterLayer)),
            "/orders/9",
            "/*func_name='f',method='GET',route='%2Forders%2F%7Bid%7D'*/",
        ),
    ];
    for (app, uri, expected) in cases {
        assert_eq!(send(app, Method::GET, uri).await, expected, "{uri}");
    }
}

#[tokio::test]
async fn a_layer_wrapped_around_the_router_sees_no_route() {
    let router = Router::new().route("/users/{id}", get(comment));
    assert_eq!(
        send(SqlCommenterLayer.layer(router), Method::GET, "/users/1").await,
        "/*func_name='f',method='GET'*/"
    );
}

#[tokio::test]
async fn spawned_work_has_no_route_unless_carried() {
    async fn spawning() -> String {
        let bare = tokio::spawn(comment()).await.unwrap();
        let carried = tokio::spawn(carry(comment())).await.unwrap();
        let blocking = tokio::task::spawn_blocking(carry_fn(|| with_request(COMMENT).into_owned()))
            .await
            .unwrap();
        format!("{bare} {carried} {blocking}")
    }
    let app = Router::new()
        .route("/jobs", post(spawning))
        .layer(SqlCommenterLayer);
    assert_eq!(
        send(app, Method::POST, "/jobs").await,
        "/*func_name='f'*/ /*func_name='f',method='POST',route='%2Fjobs'*/ /*func_name='f',method='POST',route='%2Fjobs'*/"
    );
}

#[tokio::test]
async fn outside_a_request_there_is_no_scope() {
    assert_eq!(comment().await, COMMENT);
}

/// Two requests on different routes in flight at once: each handler waits until the other has
/// started, then reads its comment.
fn concurrent_app() -> Router {
    use std::sync::Arc;
    use tokio::sync::Barrier;

    async fn wait_then_comment(
        axum::extract::State(both): axum::extract::State<Arc<Barrier>>,
    ) -> String {
        both.wait().await;
        comment().await
    }
    Router::new()
        .route("/users/{id}", get(wait_then_comment))
        .route("/orders/{id}", post(wait_then_comment))
        .layer(SqlCommenterLayer)
        .with_state(Arc::new(Barrier::new(2)))
}

const USERS: &str = "/*func_name='f',method='GET',route='%2Fusers%2F%7Bid%7D'*/";
const ORDERS: &str = "/*func_name='f',method='POST',route='%2Forders%2F%7Bid%7D'*/";

#[tokio::test]
async fn concurrent_requests_on_one_task_keep_their_own_route() {
    let app = concurrent_app();
    let (users, orders) = tokio::join!(
        send(app.clone(), Method::GET, "/users/1"),
        send(app, Method::POST, "/orders/2"),
    );
    assert_eq!((users.as_str(), orders.as_str()), (USERS, ORDERS));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn concurrent_requests_on_two_threads_keep_their_own_route() {
    let app = concurrent_app();
    let users = tokio::spawn(send(app.clone(), Method::GET, "/users/1"));
    let orders = tokio::spawn(send(app, Method::POST, "/orders/2"));
    assert_eq!(
        (
            users.await.unwrap().as_str(),
            orders.await.unwrap().as_str()
        ),
        (USERS, ORDERS)
    );
}
