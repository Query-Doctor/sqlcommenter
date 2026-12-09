//! Real axum and actix-web handlers send a query from one call site in `users.rs`; Postgres
//! records it with the route pattern and method of the request that reached it, and with
//! neither outside a request.
//!
//! pg_stat_statements keeps the first text it sees per statement, and texts that differ only
//! in their comment are one statement, so each step resets it and reads back one text. The
//! pool has one connection, so a second route reuses the connection that prepared the first.
//!
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
//!  cargo test --test web -- --include-ignored`
//! Set `SQLCOMMENTER_RECORDED` to a file path to append each recorded text to it as a JSON
//! string per line, for `check-tags.mjs`.

mod users;

use std::future::Future;
use std::io::Write;

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::Request;
use sqlcommenter_actix_web::SqlCommenter;
use sqlcommenter_axum::SqlCommenterLayer;
use sqlcommenter_test_support::{assert_tags, database_url};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use tower::ServiceExt;

/// Tests reset pg_stat_statements for the whole database, so they take turns.
static DATABASE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn pool() -> PgPool {
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect(&database_url())
        .await
        .expect("connect");
    sqlx::raw_sql(
        "create table if not exists routed_users (id int primary key, name text not null);
         insert into routed_users values (1, 'ada') on conflict do nothing;",
    )
    .execute(&pool)
    .await
    .expect("create table");
    pool
}

/// Runs `step` on fresh statistics and returns the one text Postgres recorded for the query.
async fn recorded(pool: &PgPool, step: impl Future<Output = String>) -> String {
    sqlx::query("select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()))")
        .execute(pool)
        .await
        .expect("reset");
    assert_eq!(step.await, "ada");
    let texts: Vec<String> = sqlx::query_scalar(
        "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
         where d.datname = current_database() and query like '%from routed_users%'
           and query not like '%pg_stat_statements%'",
    )
    .fetch_all(pool)
    .await
    .expect("read pg_stat_statements");
    assert_eq!(texts.len(), 1, "{texts:#?}");
    let text = texts.into_iter().next().unwrap();
    if let Ok(path) = std::env::var("SQLCOMMENTER_RECORDED") {
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap();
        writeln!(
            file,
            "\"{}\"",
            text.replace('\\', "\\\\")
                .replace('"', "\\\"")
                .replace('\n', "\\n")
        )
        .unwrap();
    }
    text
}

/// The call site's tags, plus `method` and `route` when given.
fn assert_site(text: &str, file: &str, func: &str, method: Option<&str>, route: Option<&str>) {
    let mut expected = vec![("db_driver", "sqlx"), ("file", file), ("func_name", func)];
    expected.extend(method.map(|m| ("method", m)));
    expected.extend(route.map(|r| ("route", r)));
    assert_tags(text, &expected);
}

fn assert_request(text: &str, method: Option<&str>, route: Option<&str>) {
    assert!(
        text.starts_with("select name from routed_users where id = $1/*"),
        "{text}"
    );
    assert_site(text, "tests/web/users.rs:10:20", "load_user", method, route);
}

async fn load(pool: PgPool, id: i32) -> String {
    users::load_user(&pool, id).await.expect("load_user")
}

const USERS_ID: Option<&str> = Some("/users/{id}");
const ADMIN_USERS_ID: Option<&str> = Some("/admin/users/{id}");

/// A path no route matches, with a token in it and in its query string.
const UNMATCHED: &str = "/reset-password/abc123?token=s3cret";

/// A query from a request no route matched: its method, and nothing of its URL.
#[track_caller]
fn assert_unmatched(text: &str) {
    assert_request(text, Some("GET"), None);
    assert!(
        !text.contains("abc123") && !text.contains("s3cret"),
        "{text}"
    );
}

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn axum_handlers_send_their_route_and_method() {
    use axum::Router;
    use axum::routing::{get, post};

    let _turn = DATABASE.lock().await;
    let pool = pool().await;
    async fn show(State(pool): State<PgPool>, Path(id): Path<i32>) -> String {
        load(pool, id).await
    }
    async fn spawned(State(pool): State<PgPool>, Path(id): Path<i32>) -> String {
        tokio::spawn(load(pool, id)).await.unwrap()
    }
    async fn unmatched(State(pool): State<PgPool>) -> String {
        load(pool, 1).await
    }
    async fn carried(State(pool): State<PgPool>, Path(id): Path<i32>) -> String {
        tokio::spawn(sqlcommenter_axum::carry(load(pool, id)))
            .await
            .unwrap()
    }
    let app = Router::new()
        .route("/users/{id}", get(show))
        .nest("/admin", Router::new().route("/users/{id}", post(show)))
        .route("/users/{id}/spawned", get(spawned))
        .route("/users/{id}/carried", get(carried))
        .fallback(unmatched)
        .layer(SqlCommenterLayer)
        .with_state(pool.clone());
    let send = |method: &str, uri: &str| {
        let request = Request::builder()
            .method(method)
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        let app = app.clone();
        async move {
            let response = app.oneshot(request).await.unwrap();
            let body = axum::body::to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap();
            String::from_utf8(body.to_vec()).unwrap()
        }
    };

    let first = recorded(&pool, send("GET", "/users/1")).await;
    assert_request(&first, Some("GET"), USERS_ID);
    let second = recorded(&pool, send("POST", "/admin/users/1")).await;
    assert_request(&second, Some("POST"), ADMIN_USERS_ID);
    let outside = recorded(&pool, load(pool.clone(), 1)).await;
    assert_request(&outside, None, None);
    let spawned = recorded(&pool, send("GET", "/users/1/spawned")).await;
    assert_request(&spawned, None, None);
    let carried = recorded(&pool, send("GET", "/users/1/carried")).await;
    assert_request(&carried, Some("GET"), Some("/users/{id}/carried"));
    let unmatched = recorded(&pool, send("GET", UNMATCHED)).await;
    assert_unmatched(&unmatched);
}

#[actix_web::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn actix_handlers_send_their_route_and_method() {
    use actix_web::test::{TestRequest, call_and_read_body, init_service};
    use actix_web::{App, web};

    let _turn = DATABASE.lock().await;
    let pool = pool().await;
    async fn show(pool: web::Data<PgPool>, id: web::Path<i32>) -> String {
        load(pool.get_ref().clone(), *id).await
    }
    async fn spawned(pool: web::Data<PgPool>, id: web::Path<i32>) -> String {
        actix_web::rt::spawn(load(pool.get_ref().clone(), *id))
            .await
            .unwrap()
    }
    async fn unmatched(pool: web::Data<PgPool>) -> String {
        load(pool.get_ref().clone(), 1).await
    }
    async fn carried(pool: web::Data<PgPool>, id: web::Path<i32>) -> String {
        let work = sqlcommenter_actix_web::carry(load(pool.get_ref().clone(), *id));
        actix_web::rt::spawn(work).await.unwrap()
    }
    let app = init_service(
        App::new()
            .app_data(web::Data::new(pool.clone()))
            .wrap(SqlCommenter)
            .route("/users/{id}", web::get().to(show))
            .service(web::scope("/admin").route("/users/{id}", web::post().to(show)))
            .route("/users/{id}/spawned", web::get().to(spawned))
            .route("/users/{id}/carried", web::get().to(carried))
            .default_service(web::to(unmatched)),
    )
    .await;
    let send = |request: TestRequest| {
        let request = request.to_request();
        let app = &app;
        async move { String::from_utf8(call_and_read_body(app, request).await.to_vec()).unwrap() }
    };

    let first = recorded(&pool, send(TestRequest::get().uri("/users/1"))).await;
    assert_request(&first, Some("GET"), USERS_ID);
    let second = recorded(&pool, send(TestRequest::post().uri("/admin/users/1"))).await;
    assert_request(&second, Some("POST"), ADMIN_USERS_ID);
    let outside = recorded(&pool, load(pool.clone(), 1)).await;
    assert_request(&outside, None, None);
    let spawned = recorded(&pool, send(TestRequest::get().uri("/users/1/spawned"))).await;
    assert_request(&spawned, None, None);
    let carried = recorded(&pool, send(TestRequest::get().uri("/users/1/carried"))).await;
    assert_request(&carried, Some("GET"), Some("/users/{id}/carried"));
    let unmatched = recorded(&pool, send(TestRequest::get().uri(UNMATCHED))).await;
    assert_unmatched(&unmatched);
}

/// Handlers for two requests in flight at once: each waits at the barrier until the other
/// has started, then sends its query.
#[derive(Clone)]
struct Concurrent {
    pool: PgPool,
    both_started: std::sync::Arc<tokio::sync::Barrier>,
}

impl Concurrent {
    fn new(pool: PgPool) -> Self {
        Self {
            pool,
            both_started: std::sync::Arc::new(tokio::sync::Barrier::new(2)),
        }
    }

    async fn load(&self, id: i32) -> String {
        self.both_started.wait().await;
        users::load_user(&self.pool, id).await.expect("load_user")
    }

    async fn shout(&self, id: i32) -> String {
        self.both_started.wait().await;
        users::shout_user(&self.pool, id).await.expect("shout_user")
    }

    /// The texts Postgres recorded for the two requests, each from its own route.
    async fn assert_recorded(&self) {
        let texts: Vec<String> = sqlx::query_scalar(
            "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
             where d.datname = current_database() and query like '%from routed_users%'
               and query not like '%pg_stat_statements%' order by query",
        )
        .fetch_all(&self.pool)
        .await
        .expect("read pg_stat_statements");
        assert_eq!(texts.len(), 2, "{texts:#?}");
        assert_site(
            &texts[0],
            "tests/web/users.rs:10:20",
            "load_user",
            Some("GET"),
            USERS_ID,
        );
        assert_site(
            &texts[1],
            "tests/web/users.rs:18:20",
            "shout_user",
            Some("POST"),
            ADMIN_USERS_ID,
        );
    }

    async fn reset(&self) {
        sqlx::query("select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()))")
            .execute(&self.pool)
            .await
            .expect("reset");
    }
}

/// Two requests on different routes, run as two tasks on a multi-threaded runtime.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn concurrent_axum_requests_keep_their_own_routes() {
    use axum::Router;
    use axum::routing::{get, post};

    let _turn = DATABASE.lock().await;
    let shared = Concurrent::new(pool().await);
    async fn show(State(s): State<Concurrent>, Path(id): Path<i32>) -> String {
        s.load(id).await
    }
    async fn shout(State(s): State<Concurrent>, Path(id): Path<i32>) -> String {
        s.shout(id).await
    }
    let app = Router::new()
        .route("/users/{id}", get(show))
        .route("/admin/users/{id}", post(shout))
        .layer(SqlCommenterLayer)
        .with_state(shared.clone());
    let send = |method: &str, uri: &str| {
        let request = Request::builder()
            .method(method)
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        tokio::spawn(app.clone().oneshot(request))
    };

    shared.reset().await;
    let (first, second) = (send("GET", "/users/1"), send("POST", "/admin/users/1"));
    assert!(first.await.unwrap().unwrap().status().is_success());
    assert!(second.await.unwrap().unwrap().status().is_success());
    shared.assert_recorded().await;
}

/// Two requests on different routes, interleaved on actix's single-threaded runtime.
#[actix_web::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn concurrent_actix_requests_keep_their_own_routes() {
    use actix_web::test::{TestRequest, call_service, init_service};
    use actix_web::{App, web};

    let _turn = DATABASE.lock().await;
    let shared = Concurrent::new(pool().await);
    async fn show(s: web::Data<Concurrent>, id: web::Path<i32>) -> String {
        s.load(*id).await
    }
    async fn shout(s: web::Data<Concurrent>, id: web::Path<i32>) -> String {
        s.shout(*id).await
    }
    let app = init_service(
        App::new()
            .app_data(web::Data::new(shared.clone()))
            .wrap(SqlCommenter)
            .route("/users/{id}", web::get().to(show))
            .service(web::scope("/admin").route("/users/{id}", web::post().to(shout))),
    )
    .await;

    shared.reset().await;
    let (first, second) = tokio::join!(
        call_service(&app, TestRequest::get().uri("/users/1").to_request()),
        call_service(&app, TestRequest::post().uri("/admin/users/1").to_request()),
    );
    assert!(first.status().is_success() && second.status().is_success());
    shared.assert_recorded().await;
}
