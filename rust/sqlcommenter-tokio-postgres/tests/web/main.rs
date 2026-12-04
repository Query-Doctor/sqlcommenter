//! Real axum and actix-web handlers send a query from one call site in `users.rs`; Postgres
//! records it with the route pattern and method of the request that reached it, and with
//! neither outside a request.
//!
//! pg_stat_statements keeps the first text it sees per statement, and texts that differ only
//! in their comment are one statement, so each step resets it and reads back one text. The
//! pool has one connection, so a second route reuses the connection that prepared the first.
//!
//! `SQLCOMMENTER_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:49792/pilot_rust_routes \
//!  cargo test --test web -- --ignored`
//! Set `SQLCOMMENTER_RECORDED` to a file path to append each recorded text to it as a JSON
//! string per line, for `check-tags.mjs`.

mod users;

use std::future::Future;
use std::io::Write;

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::Request;
use deadpool_postgres::Pool;
use sqlcommenter_actix_web::SqlCommenter;
use sqlcommenter_axum::SqlCommenterLayer;
use tokio_postgres::NoTls;
use tower::ServiceExt;

/// Tests reset pg_stat_statements for the whole database, so they take turns.
static DATABASE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn tag_value<'a>(sql: &'a str, key: &str) -> Option<&'a str> {
    let start = sql.find(&format!(",{key}='"))? + key.len() + 3;
    let len = sql[start..].find('\'')?;
    Some(&sql[start..start + len])
}

async fn pool() -> Pool {
    let config: tokio_postgres::Config = std::env::var("SQLCOMMENTER_TEST_DATABASE_URL")
        .expect("set SQLCOMMENTER_TEST_DATABASE_URL to a database with pg_stat_statements")
        .parse()
        .expect("a postgres:// URL");
    let manager = deadpool_postgres::Manager::from_config(
        config,
        NoTls,
        deadpool_postgres::ManagerConfig {
            recycling_method: deadpool_postgres::RecyclingMethod::Fast,
        },
    );
    let pool = Pool::builder(manager)
        .max_size(1)
        .build()
        .expect("deadpool");
    pool.get()
        .await
        .expect("connect")
        .batch_execute(
            "create table if not exists routed_users (id int primary key, name text not null);
             insert into routed_users values (1, 'ada') on conflict do nothing;",
        )
        .await
        .expect("create table");
    pool
}

/// Runs `step` on fresh statistics and returns the one text Postgres recorded for the query.
async fn recorded(pool: &Pool, step: impl Future<Output = String>) -> String {
    pool.get()
        .await
        .unwrap()
        .execute("select pg_stat_statements_reset(dbid => (select oid from pg_database where datname = current_database()))", &[])
        .await
        .expect("reset");
    assert_eq!(step.await, "ada");
    let texts: Vec<String> = pool
        .get()
        .await
        .unwrap()
        .query(
            "select query from pg_stat_statements s join pg_database d on d.oid = s.dbid
             where d.datname = current_database() and query like '%from routed_users%'
               and query not like '%pg_stat_statements%'",
            &[],
        )
        .await
        .expect("read pg_stat_statements")
        .iter()
        .map(|row| row.get(0))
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

fn assert_request(text: &str, method: Option<&str>, route: Option<&str>) {
    assert!(
        text.starts_with("select name from routed_users where id = $1/*db_driver='tokio-postgres',file='tests%2Fweb%2Fusers.rs%3A9%3A25',func_name='load_user'"),
        "{text}"
    );
    assert!(text.ends_with("'*/"), "{text}");
    assert_eq!(tag_value(text, "method"), method, "{text}");
    assert_eq!(tag_value(text, "route"), route, "{text}");
}

async fn load(pool: Pool, id: i32) -> String {
    users::load_user(&pool, id).await
}

const USERS_ID: Option<&str> = Some("%2Fusers%2F%7Bid%7D");
const ADMIN_USERS_ID: Option<&str> = Some("%2Fadmin%2Fusers%2F%7Bid%7D");
const CARRIED: Option<&str> = Some("%2Fusers%2F%7Bid%7D%2Fcarried");

#[tokio::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn axum_handlers_send_their_route_and_method() {
    use axum::Router;
    use axum::routing::{get, post};

    let _turn = DATABASE.lock().await;
    let pool = pool().await;
    async fn show(State(pool): State<Pool>, Path(id): Path<i32>) -> String {
        load(pool, id).await
    }
    async fn spawned(State(pool): State<Pool>, Path(id): Path<i32>) -> String {
        tokio::spawn(load(pool, id)).await.unwrap()
    }
    async fn carried(State(pool): State<Pool>, Path(id): Path<i32>) -> String {
        tokio::spawn(sqlcommenter_axum::carry(load(pool, id)))
            .await
            .unwrap()
    }
    let app = Router::new()
        .route("/users/{id}", get(show))
        .route("/admin/users/{id}", post(show))
        .route("/users/{id}/spawned", get(spawned))
        .route("/users/{id}/carried", get(carried))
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
    assert_request(&carried, Some("GET"), CARRIED);
}

#[actix_web::test]
#[ignore = "needs Postgres with pg_stat_statements; set SQLCOMMENTER_TEST_DATABASE_URL"]
async fn actix_handlers_send_their_route_and_method() {
    use actix_web::test::{TestRequest, call_and_read_body, init_service};
    use actix_web::{App, web};

    let _turn = DATABASE.lock().await;
    let pool = pool().await;
    async fn show(pool: web::Data<Pool>, id: web::Path<i32>) -> String {
        load(pool.get_ref().clone(), *id).await
    }
    async fn spawned(pool: web::Data<Pool>, id: web::Path<i32>) -> String {
        actix_web::rt::spawn(load(pool.get_ref().clone(), *id))
            .await
            .unwrap()
    }
    async fn carried(pool: web::Data<Pool>, id: web::Path<i32>) -> String {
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
            .route("/users/{id}/carried", web::get().to(carried)),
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
    assert_request(&carried, Some("GET"), CARRIED);
}
