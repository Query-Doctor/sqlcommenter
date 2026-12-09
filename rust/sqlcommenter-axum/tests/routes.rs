//! Real axum routers, with handlers that return the comment a query would carry.

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request};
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
