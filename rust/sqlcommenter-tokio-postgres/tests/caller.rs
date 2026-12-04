//! `sql!` appends the comment of the function that contains it, once per call site.

use sqlcommenter_tokio_postgres::{caller_comment, sql, tag_sql};

fn tag<'a>(sql: &'a str, key: &str) -> &'a str {
    let start = sql.rfind(&format!("{key}='")).expect("tag") + key.len() + 2;
    &sql[start..start + sql[start..].find('\'').expect("closing quote")]
}

mod handlers {
    use sqlcommenter_tokio_postgres::sql;

    // Named like the macro's own internal item, to show the two do not collide.
    pub const SQL: &str = "select id from users";

    pub fn load_user() -> String {
        sql!("select name from users where id = $1").to_owned()
    }

    pub async fn load_user_async() -> String {
        sql!("select name from users where id = $1").to_owned()
    }

    pub async fn nested_in_closure() -> String {
        let nested = async {
            let in_closure = || sql!("select 1").to_owned();
            in_closure()
        };
        nested.await
    }

    pub struct UserRepo;

    impl UserRepo {
        pub async fn find(&self) -> String {
            sql!(SQL).to_owned()
        }
    }

    pub trait Repo {
        fn get(&self) -> String;
    }

    impl Repo for UserRepo {
        fn get(&self) -> String {
            sql!(concat!("select id ", "from users")).to_owned()
        }
    }

    /// Where each call's text lives: outside a request, in the call site's cache.
    pub fn same_site_twice() -> [*const u8; 2] {
        let mut out = [std::ptr::null(); 2];
        for slot in &mut out {
            *slot = sql!("select 1").as_ptr();
        }
        out
    }
}

#[tokio::test]
async fn names_the_function_not_the_macro_or_a_closure() {
    use handlers::Repo;
    assert_eq!(tag(&handlers::load_user(), "func_name"), "load_user");
    assert_eq!(
        tag(&handlers::load_user_async().await, "func_name"),
        "load_user_async"
    );
    assert_eq!(
        tag(&handlers::nested_in_closure().await, "func_name"),
        "nested_in_closure"
    );
    assert_eq!(
        tag(&handlers::UserRepo.find().await, "func_name"),
        "UserRepo%3A%3Afind"
    );
    assert_eq!(
        tag(&handlers::UserRepo.get(), "func_name"),
        "%3CUserRepo%20as%20Repo%3E%3A%3Aget"
    );
}

#[test]
fn appends_the_whole_comment_with_file_line_and_column() {
    let (sql, line) = (sql!("select 1"), line!());
    assert_eq!(
        sql,
        format!(
            "select 1/*db_driver='tokio-postgres',file='tests%2Fcaller.rs%3A{line}%3A24',func_name='appends_the_whole_comment_with_file_line_and_column'*/"
        )
    );
}

#[tokio::test]
async fn accepts_constants_and_keeps_their_text() {
    use handlers::Repo;
    let from_concat = handlers::UserRepo.get();
    assert!(
        from_concat.starts_with("select id from users/*"),
        "{from_concat}"
    );
    let from_const = handlers::UserRepo.find().await;
    assert!(
        from_const.starts_with("select id from users/*"),
        "{from_const}"
    );
}

#[test]
fn puts_the_comment_before_a_trailing_semicolon() {
    let sql = sql!("select 1 ;\n");
    assert!(
        sql.starts_with("select 1/*db_driver='tokio-postgres',"),
        "{sql}"
    );
    assert!(sql.ends_with("'*/;"), "{sql}");
}

#[test]
fn leaves_a_statement_that_already_ends_with_a_comment() {
    assert_eq!(sql!("select 1 /*app='acme'*/;"), "select 1 /*app='acme'*/;");
}

#[test]
fn the_same_call_site_returns_the_same_cached_text() {
    let [first, second] = handlers::same_site_twice();
    assert_eq!(first, second);
}

#[test]
fn run_time_sql_gets_the_call_site_comment_each_time() {
    let tagged: Vec<String> = ["users", "orders"]
        .iter()
        .map(|table| tag_sql(&format!("select count(*) from {table}"), &caller_comment!()))
        .collect();
    assert!(tagged[0].starts_with("select count(*) from users/*"));
    assert!(tagged[1].starts_with("select count(*) from orders/*"));
    assert_eq!(tag(&tagged[0], "file"), tag(&tagged[1], "file"));
    assert_eq!(
        tag(&tagged[0], "func_name"),
        "run_time_sql_gets_the_call_site_comment_each_time"
    );
}
