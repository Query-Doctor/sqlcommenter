//! Byte-for-byte port of the Node packages' `serializeTags`, `appendComment` and
//! `alreadyHasTrailingComment`, so every language writes the same comment.

/// Encodes like JavaScript's `encodeURIComponent`: `A-Z a-z 0-9 - _ . ! ~ * ' ( )` stay as
/// they are, every other UTF-8 byte becomes `%XX` with uppercase hex (a space is `%20`).
pub fn encode_uri_component(value: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(value.len());
    for &byte in value.as_bytes() {
        let unreserved = byte.is_ascii_alphanumeric()
            || matches!(
                byte,
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
            );
        if unreserved {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push(HEX[(byte >> 4) as usize] as char);
            out.push(HEX[(byte & 0x0F) as usize] as char);
        }
    }
    out
}

fn serialize_part(raw: &str) -> String {
    encode_uri_component(raw).replace('\'', "\\'")
}

/// `key='value'`, both serialized.
pub(crate) fn serialize_pair(key: &str, value: &str) -> String {
    format!("{}='{}'", serialize_part(key), serialize_part(value))
}

/// Builds `/*db_driver='…',file='…',func_name='…'*/`. The keys are written in this fixed
/// order, which is the alphabetical order the Node reference sorts them into. A key whose
/// value is empty is left out.
pub fn serialize_comment(db_driver: &str, file: &str, func_name: &str) -> String {
    let tags = [
        ("db_driver", db_driver),
        ("file", file),
        ("func_name", func_name),
    ];
    let parts: Vec<String> = tags
        .iter()
        .filter(|(_, value)| !value.is_empty())
        .map(|(key, value)| serialize_pair(key, value))
        .collect();
    format!("/*{}*/", parts.join(","))
}

/// JavaScript's `trimEnd`. Rust's `trim_end` differs on two characters: it trims U+0085,
/// which JavaScript keeps, and keeps U+FEFF, which JavaScript trims.
fn js_trim_end(s: &str) -> &str {
    s.trim_end_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{FEFF}')
}

/// True when the statement already ends with a comment, optionally followed by `;`.
/// A comment anywhere else (an optimizer hint, `*/` inside a string) does not count.
pub fn already_has_trailing_comment(sql: &str) -> bool {
    let mut end = js_trim_end(sql);
    if let Some(stripped) = end.strip_suffix(';') {
        end = js_trim_end(stripped);
    }
    end.ends_with("*/")
}

/// Appends the comment, keeping a trailing `;` last: pg_stat_statements drops a comment
/// that follows the `;`. Without a trailing `;` the result is exactly `sql + comment`.
pub fn append_comment(sql: &str, comment: &str) -> String {
    let end = js_trim_end(sql);
    match end.strip_suffix(';') {
        Some(body) => format!("{}{comment};", js_trim_end(body)),
        None => format!("{sql}{comment}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn func_name_only(value: &str) -> String {
        format!("/*func_name='{}'*/", serialize_part(value))
    }

    // Expected strings were produced by running the Node reference
    // (sqlcommenter-drizzle/src/sqlcommenter.ts, `serializeTags`) on the same inputs.
    #[test]
    fn values_match_the_node_reference() {
        let cases = [
            ("plain", "/*func_name='plain'*/"),
            ("a b", "/*func_name='a%20b'*/"),
            ("it's", "/*func_name='it\\'s'*/"),
            ("a*/b", "/*func_name='a*%2Fb'*/"),
            ("café", "/*func_name='caf%C3%A9'*/"),
            ("src/a.rs:1:2", "/*func_name='src%2Fa.rs%3A1%3A2'*/"),
            ("100%", "/*func_name='100%25'*/"),
            ("!~*'()-_.", "/*func_name='!~*\\'()-_.'*/"),
            ("x+y=z&q?#", "/*func_name='x%2By%3Dz%26q%3F%23'*/"),
            ("日本", "/*func_name='%E6%97%A5%E6%9C%AC'*/"),
        ];
        for (input, expected) in cases {
            assert_eq!(func_name_only(input), expected, "input {input:?}");
        }
    }

    #[test]
    fn keys_are_encoded_and_escaped_like_values() {
        assert_eq!(
            format!("/*{}='v'*/", serialize_part("k'ey é")),
            "/*k\\'ey%20%C3%A9='v'*/"
        );
    }

    #[test]
    fn comment_matches_the_node_reference_with_keys_sorted() {
        assert_eq!(
            serialize_comment("sqlx", "src/a.rs:1:2", "load_user"),
            "/*db_driver='sqlx',file='src%2Fa.rs%3A1%3A2',func_name='load_user'*/"
        );
    }

    #[test]
    fn an_empty_value_is_left_out_never_sent_as_empty_quotes() {
        assert_eq!(
            serialize_comment("sqlx", "src/a.rs:1:2", ""),
            "/*db_driver='sqlx',file='src%2Fa.rs%3A1%3A2'*/"
        );
    }

    const TAG: &str = "/*db_driver='x'*/";

    // Expected strings from the Node reference's `appendComment` and
    // `alreadyHasTrailingComment` on the same inputs, quirks included.
    #[test]
    fn placement_matches_the_node_reference() {
        let cases = [
            ("select 1", "select 1/*db_driver='x'*/"),
            ("select 1;", "select 1/*db_driver='x'*/;"),
            ("select 1 ;\n", "select 1/*db_driver='x'*/;"),
            ("select 1\n", "select 1\n/*db_driver='x'*/"),
            ("select ';' as a", "select ';' as a/*db_driver='x'*/"),
            (
                "select 1; select 2 -- done",
                "select 1; select 2 -- done/*db_driver='x'*/",
            ),
            ("/*hint*/ select 1", "/*hint*/ select 1/*db_driver='x'*/"),
        ];
        for (sql, expected) in cases {
            assert_eq!(append_comment(sql, TAG), expected, "sql {sql:?}");
        }
    }

    #[test]
    fn trims_whitespace_the_way_javascript_does() {
        assert_eq!(
            append_comment("select 1;\u{FEFF}", "/*t*/"),
            "select 1/*t*/;"
        );
        assert_eq!(
            append_comment("select 1;\u{85}", "/*t*/"),
            "select 1;\u{85}/*t*/"
        );
        assert_eq!(
            append_comment("select 1\u{3000};", "/*t*/"),
            "select 1/*t*/;"
        );
        assert!(already_has_trailing_comment("select 1/*a*/;\u{FEFF}"));
        assert!(!already_has_trailing_comment("select 1/*a*/;\u{85}"));
    }

    #[test]
    fn only_a_trailing_comment_counts_as_already_tagged() {
        assert!(already_has_trailing_comment("select 1/*a*/"));
        assert!(already_has_trailing_comment("select 1/*a*/ ;  "));
        assert!(already_has_trailing_comment("select 1/*db_driver='x'*/;\n"));
        assert!(!already_has_trailing_comment("select 1;"));
        assert!(!already_has_trailing_comment("select '*/' as x"));
        assert!(!already_has_trailing_comment("/*hint*/ select 1"));
    }
}
