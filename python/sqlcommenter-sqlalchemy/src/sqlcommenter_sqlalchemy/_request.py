"""The web request a statement belongs to, when query-doctor-sqlcommenter is installed.

Its Flask integration reads Flask's request, and its FastAPI middleware stores
the matched route in a ContextVar. This package does not depend on it: without
it, statements carry no request keys.
"""
try:
    from google.cloud.sqlcommenter.fastapi import get_fastapi_info
    from google.cloud.sqlcommenter.flask import get_flask_info
except ImportError:
    get_fastapi_info = get_flask_info = None

# The request keys of SPEC.md, plus the framework and controller that
# google.cloud.sqlcommenter's executor for SQLAlchemy used to send.
_KEYS = ("controller", "framework", "method", "route")


def request_tags():
    if get_flask_info is None:
        return []
    info = get_flask_info() or get_fastapi_info()
    return [(key, info[key]) for key in _KEYS if info.get(key)]
