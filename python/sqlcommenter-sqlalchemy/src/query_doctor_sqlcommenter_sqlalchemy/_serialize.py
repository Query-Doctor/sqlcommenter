"""SQLCommenter serialization, byte for byte the same as the Node packages in this repo."""
from typing import Iterable, Tuple
from urllib.parse import quote

# encodeURIComponent leaves these unescaped on top of quote()'s own `_.-~`.
_URI_COMPONENT_SAFE = "!*'()"


def _encode(text: str) -> str:
    # The spec encodes first, then escapes `'` so the value can sit in single quotes.
    return quote(text, safe=_URI_COMPONENT_SAFE).replace("'", "\\'")


def serialize_tags(tags: Iterable[Tuple[str, str]]) -> str:
    pairs = sorted(f"{_encode(key)}='{_encode(str(value))}'" for key, value in tags)
    if not pairs:
        return ""
    return "/*" + ",".join(pairs) + "*/"


def already_has_trailing_comment(sql: str) -> bool:
    """Only a comment at the very end counts: an optimizer hint elsewhere is not our tags."""
    end = sql.rstrip()
    if end.endswith(";"):
        end = end[:-1].rstrip()
    return end.endswith("*/")


def append_comment(sql: str, comment: str) -> str:
    """Keeps a trailing `;` last: pg_stat_statements drops a comment that follows it."""
    end = sql.rstrip()
    if not end.endswith(";"):
        return sql + comment
    return end[:-1].rstrip() + comment + ";"
