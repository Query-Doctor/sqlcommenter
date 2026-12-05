//! Real actix-web apps, with handlers that return the comment a query would carry.

use actix_web::dev::{Service, ServiceResponse};
use actix_web::http::Method;
use actix_web::test::{TestRequest, call_and_read_body, init_service};
use actix_web::{App, guard, web};
use sqlcommenter_actix_web::{SqlCommenter, carry, carry_fn};
use sqlcommenter_core::with_request;

const COMMENT: &str = "/*func_name='f'*/";

async fn comment() -> String {
    with_request(COMMENT).into_owned()
}

async fn send<S>(app: &S, method: Method, uri: &str) -> String
where
    S: Service<actix_http::Request, Response = ServiceResponse, Error = actix_web::Error>,
{
    let body = call_and_read_body(
        app,
        TestRequest::default().method(method).uri(uri).to_request(),
    )
    .await;
    String::from_utf8(body.to_vec()).unwrap()
}

#[actix_web::test]
async fn a_handler_sees_the_route_pattern_and_method() {
    let app = init_service(
        App::new()
            .wrap(SqlCommenter)
            .route("/users/{id}", web::get().to(comment))
            .route("/users/{id}", web::post().to(comment))
            .service(web::scope("/api").route("/orders/{id}", web::get().to(comment)))
            .default_service(web::to(comment)),
    )
    .await;
    assert_eq!(
        send(&app, Method::GET, "/users/42").await,
        "/*func_name='f',method='GET',route='%2Fusers%2F%7Bid%7D'*/"
    );
    assert_eq!(
        send(&app, Method::POST, "/users/7").await,
        "/*func_name='f',method='POST',route='%2Fusers%2F%7Bid%7D'*/"
    );
    assert_eq!(
        send(&app, Method::GET, "/api/orders/9").await,
        "/*func_name='f',method='GET',route='%2Fapi%2Forders%2F%7Bid%7D'*/"
    );
    assert_eq!(
        send(&app, Method::GET, "/nowhere/42").await,
        "/*func_name='f',method='GET'*/"
    );
}

// Before routing, actix matches the path alone, so wrapped around the app the middleware
// cannot see guards. Wrapped on the resources, it runs after routing and sees the right one.
#[actix_web::test]
async fn resources_told_apart_only_by_a_guard_need_the_middleware_on_each_resource() {
    let v2 = || {
        web::resource("/items/{id}")
            .guard(guard::Header("x-v", "2"))
            .to(comment)
    };
    let v1 = || web::resource("/items/{item}").to(comment);
    let on_app = init_service(App::new().wrap(SqlCommenter).service(v2()).service(v1())).await;
    let on_each = init_service(
        App::new()
            .service(v2().wrap(SqlCommenter))
            .service(v1().wrap(SqlCommenter)),
    )
    .await;

    let v2_request = || {
        TestRequest::get()
            .uri("/items/1")
            .insert_header(("x-v", "2"))
            .to_request()
    };
    let v2_on_app = call_and_read_body(&on_app, v2_request()).await;
    let v2_on_each = call_and_read_body(&on_each, v2_request()).await;
    for body in [v2_on_app, v2_on_each] {
        assert_eq!(
            body,
            "/*func_name='f',method='GET',route='%2Fitems%2F%7Bid%7D'*/"
        );
    }
    // The guard sends this request to `/items/{item}`; the app-wide middleware reports the
    // first pattern its path matches.
    assert_eq!(
        send(&on_app, Method::GET, "/items/1").await,
        "/*func_name='f',method='GET',route='%2Fitems%2F%7Bid%7D'*/"
    );
    assert_eq!(
        send(&on_each, Method::GET, "/items/1").await,
        "/*func_name='f',method='GET',route='%2Fitems%2F%7Bitem%7D'*/"
    );
}

#[actix_web::test]
async fn wrapped_on_a_scope_it_sees_the_full_pattern() {
    let app = init_service(
        App::new().service(
            web::scope("/api")
                .wrap(SqlCommenter)
                .route("/orders/{id}", web::get().to(comment)),
        ),
    )
    .await;
    assert_eq!(
        send(&app, Method::GET, "/api/orders/3").await,
        "/*func_name='f',method='GET',route='%2Fapi%2Forders%2F%7Bid%7D'*/"
    );
}

#[actix_web::test]
async fn blocking_and_spawned_work_have_no_route_unless_carried() {
    async fn spawning() -> String {
        let bare = web::block(|| with_request(COMMENT).into_owned())
            .await
            .unwrap();
        let blocked = web::block(carry_fn(|| with_request(COMMENT).into_owned()))
            .await
            .unwrap();
        let spawned = tokio::task::spawn_local(carry(comment())).await.unwrap();
        format!("{bare} {blocked} {spawned}")
    }
    let app = init_service(
        App::new()
            .wrap(SqlCommenter)
            .route("/jobs", web::post().to(spawning)),
    )
    .await;
    assert_eq!(
        send(&app, Method::POST, "/jobs").await,
        "/*func_name='f'*/ /*func_name='f',method='POST',route='%2Fjobs'*/ /*func_name='f',method='POST',route='%2Fjobs'*/"
    );
}

/// Two requests on different routes in flight at once on actix's single-threaded runtime:
/// each handler waits until the other has started, then reads its comment.
#[actix_web::test]
async fn concurrent_requests_keep_their_own_route() {
    use std::sync::Arc;
    use tokio::sync::Barrier;

    async fn wait_then_comment(both: web::Data<Arc<Barrier>>) -> String {
        both.wait().await;
        comment().await
    }
    let app = init_service(
        App::new()
            .app_data(web::Data::new(Arc::new(Barrier::new(2))))
            .wrap(SqlCommenter)
            .route("/users/{id}", web::get().to(wait_then_comment))
            .route("/orders/{id}", web::post().to(wait_then_comment)),
    )
    .await;
    let (users, orders) = tokio::join!(
        send(&app, Method::GET, "/users/1"),
        send(&app, Method::POST, "/orders/2"),
    );
    assert_eq!(
        users,
        "/*func_name='f',method='GET',route='%2Fusers%2F%7Bid%7D'*/"
    );
    assert_eq!(
        orders,
        "/*func_name='f',method='POST',route='%2Forders%2F%7Bid%7D'*/"
    );
}
