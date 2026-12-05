//! What the Rust integrations' tests share. Not published: each crate names it as a path-only
//! dev-dependency, which `cargo publish` drops.
//!
//! The tests read a statement back from Postgres and decode its comment with [`tags`], the
//! reading rule of SPEC.md section 3, so they assert what Query Doctor will read rather than
//! the raw text.

use std::collections::BTreeMap;

/// The database the end-to-end tests run against. Those tests are `#[ignore]`d, so a plain
/// `cargo test` skips them; run with `-- --include-ignored`, a missing variable fails them.
pub fn database_url() -> String {
    std::env::var("SQLCOMMENTER_TEST_DATABASE_URL")
        .expect("set SQLCOMMENTER_TEST_DATABASE_URL to a database with pg_stat_statements")
}

/// The tags of `sql`'s trailing comment, decoded as SPEC.md section 3 says a reader does.
/// Empty when the statement has no trailing comment.
pub fn tags(sql: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let (Some(open), Some(close)) = (sql.rfind("/*"), sql.rfind("*/")) else {
        return out;
    };
    let after = sql[close + 2..].trim();
    if close < open + 2 || !(after.is_empty() || after == ";") {
        return out;
    }
    for pair in sql[open + 2..close].split(',') {
        let Some((key, value)) = pair.split_once('=') else {
            continue;
        };
        if key.is_empty() || value.is_empty() {
            continue;
        }
        let value = value.strip_prefix('\'').unwrap_or(value);
        let value = value.strip_suffix('\'').unwrap_or(value);
        let (Some(key), Some(value)) = (
            percent_decode(&key.replace("\\'", "'")),
            percent_decode(&value.replace("\\'", "'")),
        ) else {
            continue;
        };
        let key = match key.as_str() {
            "symbol" => "func_name".to_owned(),
            "http_method" => "method".to_owned(),
            _ => key,
        };
        let value = match key.as_str() {
            "file" => value.split(';').next().unwrap_or_default().to_owned(),
            _ => value,
        };
        out.insert(key, value);
    }
    out
}

/// Asserts that `sql`'s comment decodes to exactly `expected`: no key missing, none extra.
#[track_caller]
pub fn assert_tags(sql: &str, expected: &[(&str, &str)]) {
    let expected: BTreeMap<String, String> = expected
        .iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect();
    assert_eq!(tags(sql), expected, "{sql}");
}

fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_the_trailing_comment() {
        assert_tags(
            "select 1/*db_driver='sqlx',file='src%2Fa.rs%3A3%3A9',func_name='%3CA%20as%20B%3E%3A%3Ac',route='%2Fusers%2F%7Bid%7D'*/;",
            &[
                ("db_driver", "sqlx"),
                ("file", "src/a.rs:3:9"),
                ("func_name", "<A as B>::c"),
                ("route", "/users/{id}"),
            ],
        );
    }

    #[test]
    fn reads_only_a_comment_at_the_end() {
        assert!(tags("select /*a='b'*/ 1").is_empty());
        assert!(tags("select 1").is_empty());
        assert_eq!(tags("select 1 /*a='b'*/ ; ")["a"], "b");
    }

    #[test]
    fn applies_the_aliases_and_keeps_the_first_file() {
        assert_tags(
            "x/*file='a.rs%3A1%3Ba.rs%3A2',http_method='GET',symbol='f'*/",
            &[("file", "a.rs:1"), ("func_name", "f"), ("method", "GET")],
        );
    }

    #[test]
    fn skips_a_pair_that_fails_to_decode() {
        assert_tags("x/*a='%zz',b='%E2%9C%93',c*/", &[("b", "\u{2713}")]);
    }
}
