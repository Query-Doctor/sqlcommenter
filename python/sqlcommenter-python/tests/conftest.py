import importlib.util
import os

import pytest

# CI sets SQLCOMMENTER_REQUIRE_PG, so a missing database fails the run instead of
# skipping every end-to-end test.
if os.environ.get("SQLCOMMENTER_REQUIRE_PG") and not os.environ.get("SQLCOMMENTER_PG"):
    raise pytest.UsageError("SQLCOMMENTER_REQUIRE_PG is set but SQLCOMMENTER_PG is not")

# Each framework's tests run only where that framework is installed, so one
# environment per framework (and per version) can run the whole suite.
collect_ignore = [
    directory
    for directory, module in [
        ("django", "django"),
        ("fastapi", "fastapi"),
        ("flask", "flask"),
        ("psycopg", "psycopg"),
        ("psycopg2", "psycopg2"),
    ]
    if importlib.util.find_spec(module) is None
]
