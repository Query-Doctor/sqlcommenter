//! What every Rust integration in this repository shares: building the
//! `/*db_driver='…',file='…',func_name='…'*/` comment for a call site, adding the `method`
//! and `route` of the request in scope, and appending it to a statement. Each integration
//! wraps [`caller_comment!`] and [`with_request`] in its own macro with its `db_driver` value.

mod caller;
#[cfg(feature = "tokio")]
pub mod request;
mod serialize;

pub use caller::{HELPER, func_name, type_name_of};
pub use serialize::{
    already_has_trailing_comment, append_comment, encode_uri_component, serialize_comment,
};

use std::borrow::Cow;

/// The comment for this call site, built once and cached in a static, so every call from the
/// same place returns the same `&'static str`.
///
/// `file` is `file!():line!():column!()` of the outermost macro call: when an integration's
/// macro expands to this one, that is the integration macro's call in the app. `func_name` is
/// the function that contains it (see [`func_name`]).
#[macro_export]
macro_rules! caller_comment {
    ($db_driver:expr) => {{
        // The name must match `HELPER`.
        fn __sqlcommenter_caller() {}
        static COMMENT: ::std::sync::OnceLock<::std::string::String> = ::std::sync::OnceLock::new();
        COMMENT
            .get_or_init(|| {
                $crate::build_comment(
                    $db_driver,
                    $crate::type_name_of(__sqlcommenter_caller),
                    ::std::module_path!(),
                    ::std::file!(),
                    ::std::line!(),
                    ::std::column!(),
                )
            })
            .as_str()
    }};
}

/// Builds a call site's comment from what [`caller_comment!`] captured there.
pub fn build_comment(
    db_driver: &str,
    helper_type_name: &str,
    module_path: &str,
    file: &str,
    line: u32,
    column: u32,
) -> String {
    serialize_comment(
        db_driver,
        &format!("{file}:{line}:{column}"),
        &func_name(helper_type_name, module_path),
    )
}

/// A call site's comment with the `method` and `route` of the request in scope added before
/// its closing `*/`, or the comment itself outside a request.
///
/// The call site's part stays cached; only a statement sent during a request pays for the
/// copy. Without the `tokio` feature no request is ever in scope.
pub fn with_request(comment: &'static str) -> Cow<'static, str> {
    #[cfg(feature = "tokio")]
    if let Some(body) = comment.strip_suffix("*/")
        && let Some(tagged) = request::with_pairs(|pairs| format!("{body}{pairs}*/"))
    {
        return Cow::Owned(tagged);
    }
    Cow::Borrowed(comment)
}

/// `sql` with `comment` appended, or `sql` itself when it already ends with a comment.
pub fn tag_sql<'a>(sql: &'a str, comment: &str) -> Cow<'a, str> {
    if already_has_trailing_comment(sql) {
        Cow::Borrowed(sql)
    } else {
        Cow::Owned(append_comment(sql, comment))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_comment_names_this_function_and_its_call_site() {
        let (comment, line) = (caller_comment!("acme"), line!());
        assert_eq!(
            comment,
            format!(
                "/*db_driver='acme',file='src%2Flib.rs%3A{line}%3A32',func_name='the_comment_names_this_function_and_its_call_site'*/"
            )
        );
    }

    #[test]
    fn outside_a_request_the_comment_is_the_cached_one() {
        let comment = caller_comment!("acme");
        assert!(matches!(with_request(comment), Cow::Borrowed(c) if std::ptr::eq(c, comment)));
    }

    #[cfg(feature = "tokio")]
    mod in_a_request {
        use super::*;
        use crate::request::{RequestKeys, carry, carry_fn};

        fn comment() -> &'static str {
            "/*db_driver='acme',file='src%2Fa.rs%3A1%3A2',func_name='f'*/"
        }

        #[test]
        fn the_method_and_route_follow_func_name_in_key_order() {
            let keys = RequestKeys::new("GET", Some("/users/{id}"));
            assert_eq!(
                keys.sync_scope(|| with_request(comment())),
                "/*db_driver='acme',file='src%2Fa.rs%3A1%3A2',func_name='f',method='GET',route='%2Fusers%2F%7Bid%7D'*/"
            );
        }

        #[test]
        fn a_request_without_a_matched_route_sends_its_method_alone() {
            let keys = RequestKeys::new("DELETE", None);
            assert_eq!(
                keys.sync_scope(|| with_request(comment())),
                "/*db_driver='acme',file='src%2Fa.rs%3A1%3A2',func_name='f',method='DELETE'*/"
            );
        }

        #[test]
        fn a_nonstandard_method_is_left_out() {
            let keys = RequestKeys::new("PURGE", Some("/cache"));
            assert_eq!(
                keys.sync_scope(|| with_request(comment())),
                "/*db_driver='acme',file='src%2Fa.rs%3A1%3A2',func_name='f',route='%2Fcache'*/"
            );
            let none = RequestKeys::new("purge", Some(""));
            assert!(matches!(
                none.sync_scope(|| with_request(comment())),
                Cow::Borrowed(_)
            ));
        }

        #[tokio::test]
        async fn the_scope_holds_across_awaits_and_ends_with_the_future() {
            let keys = RequestKeys::new("POST", Some("/orders"));
            let inside = keys
                .scope(async {
                    tokio::task::yield_now().await;
                    with_request(comment()).into_owned()
                })
                .await;
            assert!(
                inside.ends_with("method='POST',route='%2Forders'*/"),
                "{inside}"
            );
            assert_eq!(with_request(comment()), comment());
            assert_eq!(RequestKeys::current(), None);
        }

        #[tokio::test]
        async fn a_spawned_task_has_no_request_unless_carried() {
            let keys = RequestKeys::new("GET", Some("/users/{id}"));
            let (bare, carried, blocking) = keys
                .scope(async {
                    let bare = tokio::spawn(async { with_request(comment()).into_owned() });
                    let carried =
                        tokio::spawn(carry(async { with_request(comment()).into_owned() }));
                    let blocking = tokio::task::spawn_blocking(carry_fn(|| {
                        with_request(comment()).into_owned()
                    }));
                    (
                        bare.await.unwrap(),
                        carried.await.unwrap(),
                        blocking.await.unwrap(),
                    )
                })
                .await;
            assert_eq!(bare, comment());
            assert!(
                carried.ends_with("route='%2Fusers%2F%7Bid%7D'*/"),
                "{carried}"
            );
            assert_eq!(carried, blocking);
        }

        #[test]
        fn carrying_from_outside_a_request_carries_none() {
            let f = carry_fn(|| with_request(comment()));
            let keys = RequestKeys::new("GET", Some("/a"));
            // Called inside another request, the wrapped closure still runs with none.
            assert_eq!(keys.sync_scope(f), comment());
        }
    }

    #[test]
    fn tag_sql_borrows_a_statement_that_already_ends_with_a_comment() {
        assert!(matches!(
            tag_sql("select 1 /*a='b'*/;", "/*c='d'*/"),
            Cow::Borrowed(_)
        ));
        assert_eq!(tag_sql("select 1;", "/*c='d'*/"), "select 1/*c='d'*/;");
    }
}
