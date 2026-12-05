"""Reads what Postgres stored, the way Query Doctor reads it.

The end-to-end tests need a Postgres with pg_stat_statements loaded, named in
SQLCOMMENTER_PG as `user:password@host:port/db`; without it they are skipped.
CI sets SQLCOMMENTER_REQUIRE_PG, under which a missing database or a missing
package a test needs fails the run instead (see tests/conftest.py).
"""
import importlib
import inspect
import os
import re
import sys
from urllib.parse import unquote

import pytest

PG = os.environ.get("SQLCOMMENTER_PG")
REQUIRED = bool(os.environ.get("SQLCOMMENTER_REQUIRE_PG"))
needs_pg = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")


def importorskip(name):
    """pytest.importorskip, except that CI, which installs what the tests need, fails instead."""
    if REQUIRED:
        return importlib.import_module(name)
    return pytest.importorskip(name)


def connect_params():
    user, password, host, port, database = re.fullmatch(r"([^:]+):([^@]*)@([^:]+):(\d+)/(.+)", PG).groups()
    return {"dbname": database, "user": user, "password": password, "host": host, "port": int(port)}


def _driver():
    # Whichever driver this environment has; both take the same keywords.
    for name in ("psycopg", "psycopg2"):
        try:
            return importlib.import_module(name)
        except ImportError:
            continue
    raise RuntimeError("the end-to-end tests need psycopg or psycopg2")


def _run(sql, *args):
    conn = _driver().connect(**connect_params())
    try:
        conn.autocommit = True
        cur = conn.cursor()
        cur.execute(sql, *args)
        return cur.fetchall() if cur.description else None
    finally:
        conn.close()


def execute(sql):
    """Runs `sql` outside a transaction, as CREATE DATABASE needs."""
    _run(sql)


def reset():
    # pg_stat_statements keeps the first text it saw per queryid, and queryid
    # ignores column aliases: without a reset a marker alias from an earlier
    # test can share an entry whose stored text is the earlier one.
    _run("SELECT pg_stat_statements_reset()")


def recorded(pattern):
    """The one stored statement text matching the LIKE `pattern`."""
    rows = _run("SELECT query FROM pg_stat_statements WHERE query LIKE %s", (pattern,))
    assert len(rows) == 1, rows
    return rows[0][0]


def read_tags(query_text):
    """Query Doctor's reading of a trailing SQLCommenter comment (core/src/sql/analyzer.ts)."""
    end = query_text.rstrip().rstrip(";").rstrip()
    assert end.endswith("*/"), query_text
    body = end[end.rindex("/*") + 2:-2].strip()
    tags = {}
    for pair in body.split(","):
        key, value = pair.split("=")
        tags[unquote(key.replace("\\'", "'"))] = unquote(value.strip("'").replace("\\'", "'"))
    return tags


def call_site(file_tag):
    """Query Doctor's `callerPath` plus the line it strips off."""
    first = file_tag.split(";")[0].strip()
    match = re.search(r":(\d+)(?::\d+)?$", first)
    return first[: match.start()], int(match.group(1))


def tags_of(pattern):
    """The tags of the one stored statement text matching the LIKE `pattern`."""
    return read_tags(recorded(pattern))


def line_of(function, text):
    """The line of `function`'s source that contains `text`."""
    lines, first = inspect.getsourcelines(function)
    return first + next(i for i, line in enumerate(lines) if text in line)


_SAME = object()


def assert_site(tags, path, line, at, func_name, func_name_before_3_11=_SAME):
    """The tags name `path:line`, the column where `at` starts on that line, and `func_name`.

    Python gives a column from 3.11 on. Before 3.11 code objects have no
    qualified name, so `func_name` is the last part of it (or
    `func_name_before_3_11`): `Repo.load` is sent as `load`.
    """
    assert call_site(tags["file"]) == (path, line), tags
    if sys.version_info >= (3, 11):
        with open(path) as source:
            column = source.read().splitlines()[line - 1].index(at) + 1
        assert tags["file"] == f"{path}:{line}:{column}", tags
        expected = func_name
    else:
        assert tags["file"] == f"{path}:{line}", tags
        expected = func_name.rsplit(".", 1)[-1] if func_name_before_3_11 is _SAME else func_name_before_3_11
    assert tags.get("func_name") == expected, tags
