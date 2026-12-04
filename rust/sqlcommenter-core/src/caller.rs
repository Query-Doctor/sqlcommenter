//! Names the function that contains a call site, from the type name of a fn item the macro
//! declares inside it.
//!
//! `std::any::type_name` is documented as best-effort: its output is not guaranteed stable
//! across compiler versions. It is the only stable way to get the enclosing function's path;
//! there is no `function!()` macro.

/// Name of the fn item `caller_comment!` declares at the call site.
pub const HELPER: &str = "__sqlcommenter_caller";

/// Turns `type_name` of the helper fn into the calling function's name:
/// drops the helper, every `{{closure}}` segment (async fn bodies and closures), and the
/// call site's module path, so `acme_shop::users::load_user::{{closure}}::<helper>` with
/// module `acme_shop::users` becomes `load_user`. Paths outside that module stay whole.
pub fn func_name(helper_type_name: &str, module_path: &str) -> String {
    let path = helper_type_name
        .strip_suffix(HELPER)
        .and_then(|p| p.strip_suffix("::"))
        .unwrap_or(helper_type_name);
    let path = path.replace("::{{closure}}", "");
    let prefix = format!("{module_path}::");
    let mut out = String::with_capacity(path.len());
    let mut rest = path.as_str();
    // Strip the module prefix only where a path starts: the beginning, after `<`, or after a space.
    let mut at_path_start = true;
    while !rest.is_empty() {
        if at_path_start && let Some(after) = rest.strip_prefix(prefix.as_str()) {
            rest = after;
            at_path_start = false;
            continue;
        }
        let ch = rest.chars().next().expect("rest is not empty");
        out.push(ch);
        rest = &rest[ch.len_utf8()..];
        at_path_start = matches!(ch, '<' | ' ');
    }
    out
}

/// `std::any::type_name` of the value's type; `caller_comment!` passes it the fn it declares.
pub fn type_name_of<T>(_: T) -> &'static str {
    std::any::type_name::<T>()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MODULE: &str = "acme_shop::handlers";

    fn name(type_name: &str) -> String {
        func_name(&format!("{type_name}::{HELPER}"), MODULE)
    }

    // Inputs are the type names rustc 1.98 printed for a nested fn in each position.
    #[test]
    fn a_free_function_is_its_bare_name() {
        assert_eq!(name("acme_shop::handlers::load_user"), "load_user");
    }

    #[test]
    fn async_bodies_and_closures_name_the_enclosing_function() {
        assert_eq!(
            name("acme_shop::handlers::load_user::{{closure}}"),
            "load_user"
        );
        assert_eq!(
            name("acme_shop::handlers::nested::{{closure}}::{{closure}}"),
            "nested"
        );
    }

    #[test]
    fn a_method_keeps_its_type() {
        assert_eq!(
            name("acme_shop::handlers::UserRepo::find"),
            "UserRepo::find"
        );
        assert_eq!(
            name("acme_shop::handlers::UserRepo::find_async::{{closure}}"),
            "UserRepo::find_async"
        );
        assert_eq!(name("acme_shop::handlers::Gen<_>::m"), "Gen<_>::m");
    }

    #[test]
    fn a_trait_method_shortens_only_paths_in_the_call_site_module() {
        assert_eq!(
            name("<acme_shop::handlers::UserRepo as acme_shop::handlers::Repo>::get"),
            "<UserRepo as Repo>::get"
        );
        assert_eq!(
            name("<acme_shop::handlers::UserRepo as acme_shop::repo::Repo>::get"),
            "<UserRepo as acme_shop::repo::Repo>::get"
        );
    }

    #[test]
    fn a_function_nested_in_a_function_keeps_both_names() {
        assert_eq!(name("acme_shop::handlers::outer::inner"), "outer::inner");
    }

    #[test]
    fn a_lookalike_module_is_not_stripped() {
        assert_eq!(
            name("acme_shop::handlers_v2::load_user"),
            "acme_shop::handlers_v2::load_user"
        );
    }
}
