from query_doctor_sqlcommenter_sqlalchemy._serialize import (
    already_has_trailing_comment,
    append_comment,
    serialize_tags,
)


def test_no_tags_is_no_comment():
    assert serialize_tags([]) == ""


def test_tags_are_sorted_and_quoted():
    assert serialize_tags([("file", "a"), ("db_driver", "sqlalchemy")]) == (
        "/*db_driver='sqlalchemy',file='a'*/"
    )


def test_values_are_encoded_like_encode_uri_component():
    # encodeURIComponent leaves A-Z a-z 0-9 - _ . ! ~ * ' ( ) as they are.
    value = "/app/src/a b.py:12:5,x=y!~*()"
    assert serialize_tags([("file", value)]) == (
        "/*file='%2Fapp%2Fsrc%2Fa%20b.py%3A12%3A5%2Cx%3Dy!~*()'*/"
    )


def test_a_quote_is_escaped_after_encoding():
    assert serialize_tags([("func_name", "it's")]) == "/*func_name='it\\'s'*/"


def test_non_ascii_is_utf8_percent_encoded():
    assert serialize_tags([("file", "/é.py")]) == "/*file='%2F%C3%A9.py'*/"


def test_comment_goes_before_a_trailing_semicolon():
    assert append_comment("SELECT 1 ;  ", "/*a='b'*/") == "SELECT 1/*a='b'*/;"


def test_comment_is_appended_when_there_is_no_semicolon():
    assert append_comment("SELECT 1", "/*a='b'*/") == "SELECT 1/*a='b'*/"


def test_only_a_trailing_comment_counts_as_already_tagged():
    assert already_has_trailing_comment("SELECT 1 /*a='b'*/")
    assert already_has_trailing_comment("SELECT 1 /*a='b'*/ ;")
    assert not already_has_trailing_comment("SELECT /*+ SeqScan(t) */ 1")
    assert not already_has_trailing_comment("SELECT '*/' AS x")
