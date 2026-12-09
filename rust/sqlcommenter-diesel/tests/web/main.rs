//! Real axum and actix-web handlers run a query from one call site in `users.rs`, through
//! diesel's blocking `PgConnection` and diesel-async; Postgres records it with the route
//! pattern and method of the request that reached it, and with neither outside a request.
//!
//! pg_stat_statements keeps the first text it sees per statement, and texts that differ only
//! in their comment are one statement, so each step resets it and reads back one text. Each
//! connection type is one shared connection, so a second route reaches the connection whose
//! statement cache already holds the first route's statement.
//!
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:5432/postgres \
//!  cargo test --test web -- --include-ignored`
//! Set `SQLCOMMENTER_RECORDED` to a file path to append each recorded text to it as a JSON
//! string per line, for `check-tags.mjs`.

mod users;

use std::future::Future;
use std::io::Write;
use std::sync::{Arc, Mutex};

use diesel::prelude::*;
use diesel::sql_types::Text;
use diesel_async::{AsyncConnection, AsyncPgConnection};
use sqlcommenter_test_support::{assert_tags, database_url};

pub mod schema {
    diesel::table! {
        routed_users (id) {
            id -> Integer,
            name -> Text,
        }
    }
}

/// Tests reset pg_stat_statements for the whole database, so they take turns.
static DATABASE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(QueryableByName)]
struct Recorded {
    #[diesel(sql_type = Text)]
    query: String,
}

/// The blocking and the async connection the handlers share, and one to read statistics.
#[derive(Clone)]
struct Db {
    sync: Arc<Mutex<PgConnection>>,
    async_: Arc<tokio::sync::Mutex<AsyncPgConnection>>,
    reader: Arc<Mutex<PgConnection>>,
}

async fn db() -> Db {
    let mut reader = PgConnection::establish(&database_url()).expect("connect");
    diesel::connection::SimpleConnection::batch_execute(
        &mut reader,
        "create table if not exists routed_users (id int primary key, name text not null);
         insert into routed_users values (1, 'ada') on conflict do nothing;",
    )
    .expect("create table");
    Db {
        sync: Arc::new(Mutex::new(
            PgConnection::establish(&database_url()).expect("connect"),
        )),
        async_: Arc::new(tokio::sync::Mutex::new(
            AsyncPgConnection::establish(&database_url())
                .await
                .expect("connect"),
        )),
        reader: Arc::new(Mutex::new(reader)),
    }
}

impl Db {
    fn load(&self, id: i32) -> String {
        users::load_user(&mut self.sync.lock().unwrap(), id).expect("load_user")
    }

    async fn load_async(&self, id: i32) -> String {
        users::load_user_async(&mut *self.async_.lock().await, id)
            .await
            .expect("load_user_async")
    }

    /// Runs `step` on fresh statistics and returns the one text Postgres recorded for it.
    async fn recorded(&self, step: impl Future<Output = String>) -> String {
        diesel::sql_query("select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()))")
            .execute(&mut *self.reader.lock().unwrap())
            .expect("reset");
        assert_eq!(step.await, "ada");
        let texts: Vec<String> = diesel::sql_query(
            "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
             where d.datname = current_database() and query like '%FROM \"routed_users\"%'
               and query not like '%pg_stat_statements%'",
        )
        .load::<Recorded>(&mut *self.reader.lock().unwrap())
        .expect("read pg_stat_statements")
        .into_iter()
        .map(|row| row.query)
        .collect();
        assert_eq!(texts.len(), 1, "{texts:#?}");
        let text = texts.into_iter().next().unwrap();
        if let Ok(path) = std::env::var("SQLCOMMENTER_RECORDED") {
            let mut file = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
                .unwrap();
            let json = text
                .replace('\\', "\\\\")
                .replace('"', "\\\"")
                .replace('\n', "\\n");
            writeln!(file, "\"{json}\"").unwrap();
        }
        text
    }
}

/// The call site's tags, plus `method` and `route` when given.
#[track_caller]
fn assert_site(text: &str, file: &str, func: &str, method: Option<&str>, route: Option<&str>) {
    let mut expected = vec![("db_driver", "diesel"), ("file", file), ("func_name", func)];
    expected.extend(method.map(|m| ("method", m)));
    expected.extend(route.map(|r| ("route", r)));
    assert_tags(text, &expected);
}

/// `line` is where `tag!` sits in `users.rs`.
#[track_caller]
fn assert_request(text: &str, line: u32, func: &str, method: Option<&str>, route: Option<&str>) {
    assert!(
        text.starts_with(
            "SELECT \"routed_users\".\"name\" FROM \"routed_users\" WHERE (\"routed_users\".\"id\" = $1) LIMIT $2/*"
        ),
        "{text}"
    );
    let file = format!("tests/web/users.rs:{line}:5");
    assert_site(text, &file, func, method, route);
}

const SYNC: (u32, &str) = (12, "load_user");
const ASYNC: (u32, &str) = (17, "load_user_async");
const USERS_ID: Option<&str> = Some("/users/{id}");
const ADMIN_USERS_ID: Option<&str> = Some("/admin/users/{id}");
const CARRIED: Option<&str> = Some("/users/{id}/carried");
/// A path no route matches, with a token in it and in its query string.
const UNMATCHED: &str = "/reset-password/abc123?token=s3cret";

/// The steps both frameworks run: `send(method, uri)` sends a request to the app.
async fn check<F: Future<Output = String>>(
    db: &Db,
    send: impl Fn(&'static str, &'static str) -> F,
) {
    let ((sync_line, sync_func), (async_line, async_func)) = (SYNC, ASYNC);
    for (prefix, line, func) in [
        ("", sync_line, sync_func),
        ("/async", async_line, async_func),
    ] {
        let uri = |path: &str| -> &'static str { format!("{prefix}{path}").leak() };
        let route = |r: Option<&str>| r.map(|r| -> &str { format!("{prefix}{r}").leak() });
        let first = db.recorded(send("GET", uri("/users/1"))).await;
        assert_request(&first, line, func, Some("GET"), route(USERS_ID));
        let second = db.recorded(send("POST", uri("/admin/users/1"))).await;
        assert_request(&second, line, func, Some("POST"), route(ADMIN_USERS_ID));
    }
    let outside = db.recorded(async { db.load(1) }).await;
    assert_request(&outside, sync_line, sync_func, None, None);
    let outside = db.recorded(db.load_async(1)).await;
    assert_request(&outside, async_line, async_func, None, None);
    let blocking = db.recorded(send("GET", "/users/1/blocking")).await;
    assert_request(&blocking, sync_line, sync_func, None, None);
    let carried = db.recorded(send("GET", "/users/1/carried")).await;
    assert_request(&carried, sync_line, sync_func, Some("GET"), CARRIED);
    let unmatched = db.recorded(send("GET", UNMATCHED)).await;
    assert_request(&unmatched, sync_line, sync_func, Some("GET"), None);
    assert!(
        !unmatched.contains("abc123") && !unmatched.contains("s3cret"),
        "{unmatched}"
    );
}

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn axum_handlers_send_their_route_and_method() {
    use axum::Router;
    use axum::body::Body;
    use axum::extract::{Path, State};
    use axum::http::Request;
    use axum::routing::{get, post};
    use sqlcommenter_axum::{SqlCommenterLayer, carry_fn};
    use tower::ServiceExt;

    let _turn = DATABASE.lock().await;
    let db = db().await;
    async fn show(State(db): State<Db>, Path(id): Path<i32>) -> String {
        db.load(id)
    }
    async fn show_async(State(db): State<Db>, Path(id): Path<i32>) -> String {
        db.load_async(id).await
    }
    async fn blocking(State(db): State<Db>, Path(id): Path<i32>) -> String {
        tokio::task::spawn_blocking(move || db.load(id))
            .await
            .unwrap()
    }
    async fn unmatched(State(db): State<Db>) -> String {
        db.load(1)
    }
    async fn carried(State(db): State<Db>, Path(id): Path<i32>) -> String {
        tokio::task::spawn_blocking(carry_fn(move || db.load(id)))
            .await
            .unwrap()
    }
    let app = Router::new()
        .route("/users/{id}", get(show))
        .route("/admin/users/{id}", post(show))
        .nest(
            "/async",
            Router::new()
                .route("/users/{id}", get(show_async))
                .route("/admin/users/{id}", post(show_async)),
        )
        .route("/users/{id}/blocking", get(blocking))
        .route("/users/{id}/carried", get(carried))
        .fallback(unmatched)
        .layer(SqlCommenterLayer)
        .with_state(db.clone());
    check(&db, |method, uri| {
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
    })
    .await;
}

#[actix_web::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn actix_handlers_send_their_route_and_method() {
    use actix_web::http::Method;
    use actix_web::test::{TestRequest, call_and_read_body, init_service};
    use actix_web::{App, web};
    use sqlcommenter_actix_web::{SqlCommenter, carry_fn};

    let _turn = DATABASE.lock().await;
    let db = db().await;
    async fn show(db: web::Data<Db>, id: web::Path<i32>) -> String {
        db.load(*id)
    }
    async fn show_async(db: web::Data<Db>, id: web::Path<i32>) -> String {
        db.load_async(*id).await
    }
    async fn blocking(db: web::Data<Db>, id: web::Path<i32>) -> String {
        let db = db.get_ref().clone();
        web::block(move || db.load(*id)).await.unwrap()
    }
    async fn unmatched(db: web::Data<Db>) -> String {
        db.load(1)
    }
    async fn carried(db: web::Data<Db>, id: web::Path<i32>) -> String {
        let db = db.get_ref().clone();
        web::block(carry_fn(move || db.load(*id))).await.unwrap()
    }
    let app = init_service(
        App::new()
            .app_data(web::Data::new(db.clone()))
            .wrap(SqlCommenter)
            .route("/users/{id}", web::get().to(show))
            .route("/admin/users/{id}", web::post().to(show))
            .service(
                web::scope("/async")
                    .route("/users/{id}", web::get().to(show_async))
                    .route("/admin/users/{id}", web::post().to(show_async)),
            )
            .route("/users/{id}/blocking", web::get().to(blocking))
            .route("/users/{id}/carried", web::get().to(carried))
            .default_service(web::to(unmatched)),
    )
    .await;
    let app = &app;
    check(&db, |method, uri| {
        let request = TestRequest::default()
            .method(Method::from_bytes(method.as_bytes()).unwrap())
            .uri(uri)
            .to_request();
        async move { String::from_utf8(call_and_read_body(app, request).await.to_vec()).unwrap() }
    })
    .await;
}

/// Handlers for two requests in flight at once: each waits at the barrier until the other
/// has started, then sends its query on the shared diesel-async connection.
#[derive(Clone)]
struct Concurrent {
    db: Db,
    both_started: Arc<tokio::sync::Barrier>,
}

impl Concurrent {
    async fn new() -> Self {
        Self {
            db: db().await,
            both_started: Arc::new(tokio::sync::Barrier::new(2)),
        }
    }

    async fn load(&self, id: i32) -> String {
        self.both_started.wait().await;
        self.db.load_async(id).await
    }

    async fn named(&self, id: i32) -> String {
        self.both_started.wait().await;
        users::named_user_async(&mut *self.db.async_.lock().await, id)
            .await
            .expect("named_user_async")
    }

    fn reset(&self) {
        diesel::sql_query("select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()))")
            .execute(&mut *self.db.reader.lock().unwrap())
            .expect("reset");
    }

    /// The texts Postgres recorded for the two requests, each from its own route.
    fn assert_recorded(&self) {
        let texts: Vec<String> = diesel::sql_query(
            "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
             where d.datname = current_database() and query like '%FROM \"routed_users\"%'
               and query not like '%pg_stat_statements%'",
        )
        .load::<Recorded>(&mut *self.db.reader.lock().unwrap())
        .expect("read pg_stat_statements")
        .into_iter()
        .map(|row| row.query)
        .collect();
        assert_eq!(texts.len(), 2, "{texts:#?}");
        let (named, load): (Vec<&String>, Vec<&String>) =
            texts.iter().partition(|t| t.contains("IS NOT NULL"));
        assert_site(
            load[0],
            "tests/web/users.rs:17:5",
            "load_user_async",
            Some("GET"),
            USERS_ID,
        );
        assert_site(
            named[0],
            "tests/web/users.rs:26:5",
            "named_user_async",
            Some("POST"),
            ADMIN_USERS_ID,
        );
    }
}

/// Two requests on different routes, run as two tasks on a multi-threaded runtime.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn concurrent_axum_requests_keep_their_own_routes() {
    use axum::Router;
    use axum::body::Body;
    use axum::extract::{Path, State};
    use axum::http::Request;
    use axum::routing::{get, post};
    use sqlcommenter_axum::SqlCommenterLayer;
    use tower::ServiceExt;

    let _turn = DATABASE.lock().await;
    let shared = Concurrent::new().await;
    async fn show(State(s): State<Concurrent>, Path(id): Path<i32>) -> String {
        s.load(id).await
    }
    async fn named(State(s): State<Concurrent>, Path(id): Path<i32>) -> String {
        s.named(id).await
    }
    let app = Router::new()
        .route("/users/{id}", get(show))
        .route("/admin/users/{id}", post(named))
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

    shared.reset();
    let (first, second) = (send("GET", "/users/1"), send("POST", "/admin/users/1"));
    assert!(first.await.unwrap().unwrap().status().is_success());
    assert!(second.await.unwrap().unwrap().status().is_success());
    shared.assert_recorded();
}

/// Two requests on different routes, interleaved on actix's single-threaded runtime.
#[actix_web::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn concurrent_actix_requests_keep_their_own_routes() {
    use actix_web::test::{TestRequest, call_service, init_service};
    use actix_web::{App, web};
    use sqlcommenter_actix_web::SqlCommenter;

    let _turn = DATABASE.lock().await;
    let shared = Concurrent::new().await;
    async fn show(s: web::Data<Concurrent>, id: web::Path<i32>) -> String {
        s.load(*id).await
    }
    async fn named(s: web::Data<Concurrent>, id: web::Path<i32>) -> String {
        s.named(*id).await
    }
    let app = init_service(
        App::new()
            .app_data(web::Data::new(shared.clone()))
            .wrap(SqlCommenter)
            .route("/users/{id}", web::get().to(show))
            .service(web::scope("/admin").route("/users/{id}", web::post().to(named))),
    )
    .await;

    shared.reset();
    let (first, second) = tokio::join!(
        call_service(&app, TestRequest::get().uri("/users/1").to_request()),
        call_service(&app, TestRequest::post().uri("/admin/users/1").to_request()),
    );
    assert!(first.status().is_success() && second.status().is_success());
    shared.assert_recorded();
}
