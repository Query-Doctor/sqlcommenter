import os

import pytest


def pytest_configure(config):
    # CI sets this so a missing database fails the run instead of skipping every end-to-end test.
    if os.environ.get("SQLCOMMENTER_REQUIRE_PG") and not os.environ.get("SQLCOMMENTER_PG"):
        raise pytest.UsageError("SQLCOMMENTER_REQUIRE_PG is set but SQLCOMMENTER_PG is not")
