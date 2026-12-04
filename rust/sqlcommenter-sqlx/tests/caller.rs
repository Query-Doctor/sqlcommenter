//! `caller_comment!` names the function that contains it, wherever that function sits.

use std::borrow::Cow;

use sqlcommenter_sqlx::caller_comment;

fn func_name(comment: &str) -> &str {
    let start = comment.find("func_name='").expect("func_name tag") + "func_name='".len();
    &comment[start..comment.len() - "'*/".len()]
}

mod handlers {
    use std::borrow::Cow;

    use sqlcommenter_sqlx::caller_comment;

    pub fn load_user() -> Cow<'static, str> {
        caller_comment!()
    }

    pub async fn load_user_async() -> Cow<'static, str> {
        caller_comment!()
    }

    pub async fn spawn_nested() -> Cow<'static, str> {
        let nested = async {
            let in_closure = || caller_comment!();
            in_closure()
        };
        nested.await
    }

    pub struct UserRepo;

    impl UserRepo {
        pub async fn find(&self) -> Cow<'static, str> {
            caller_comment!()
        }
    }

    pub trait Repo {
        fn get(&self) -> Cow<'static, str>;
    }

    impl Repo for UserRepo {
        fn get(&self) -> Cow<'static, str> {
            caller_comment!()
        }
    }

    pub fn same_site_twice() -> [Cow<'static, str>; 2] {
        let mut out = [Cow::Borrowed(""), Cow::Borrowed("")];
        for slot in &mut out {
            *slot = caller_comment!();
        }
        out
    }
}

#[tokio::test]
async fn names_the_function_not_the_macro_or_a_closure() {
    use handlers::Repo;
    assert_eq!(func_name(&handlers::load_user()), "load_user");
    assert_eq!(
        func_name(&handlers::load_user_async().await),
        "load_user_async"
    );
    assert_eq!(func_name(&handlers::spawn_nested().await), "spawn_nested");
    assert_eq!(
        func_name(&handlers::UserRepo.find().await),
        "UserRepo%3A%3Afind"
    );
    assert_eq!(
        func_name(&handlers::UserRepo.get()),
        "%3CUserRepo%20as%20Repo%3E%3A%3Aget"
    );
}

#[test]
fn the_whole_comment_has_file_line_and_column() {
    let (comment, line) = (caller_comment!(), line!());
    assert_eq!(
        comment,
        format!(
            "/*db_driver='sqlx',file='tests%2Fcaller.rs%3A{line}%3A28',func_name='the_whole_comment_has_file_line_and_column'*/"
        )
    );
}

#[test]
fn the_same_call_site_returns_the_same_cached_comment() {
    let [first, second] = handlers::same_site_twice();
    assert!(
        matches!((&first, &second), (Cow::Borrowed(a), Cow::Borrowed(b)) if std::ptr::eq(*a, *b))
    );
}
