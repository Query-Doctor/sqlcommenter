//! What every Rust integration in this repository shares: building the
//! `/*db_driver='…',file='…',func_name='…'*/` comment for a call site and appending it to a
//! statement. Each integration wraps [`caller_comment!`] in its own macro with its
//! `db_driver` value.

mod caller;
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
    fn tag_sql_borrows_a_statement_that_already_ends_with_a_comment() {
        assert!(matches!(
            tag_sql("select 1 /*a='b'*/;", "/*c='d'*/"),
            Cow::Borrowed(_)
        ));
        assert_eq!(tag_sql("select 1;", "/*c='d'*/"), "select 1/*c='d'*/;");
    }
}
