#!/usr/bin/python
#
# Copyright 2022 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

from __future__ import annotations

from contextvars import ContextVar

try:
    import fastapi
    from fastapi import FastAPI
    from starlette.routing import Match
except ImportError:
    fastapi = None

try:
    # FastAPI 0.137.2 and later: yields the routes include_router() nests, with their full paths.
    from fastapi.routing import iter_route_contexts
except ImportError:
    iter_route_contexts = None

context = ContextVar("context", default={})


def get_fastapi_info():
    """
    Get available info from the current FastAPI request, if we're in a
    FastAPI request-response cycle. Else, return an empty dict.
    """
    return context.get()


class SQLCommenterMiddleware:
    """The ASGI application middleware.
    This class is an ASGI middleware that augment SQL statements before execution,
     with comments containing information about the code that caused its execution.

    Args:
        app: The ASGI application callable to forward requests to.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        """The ASGI application
        Args:
            scope: An ASGI environment.
            receive: An awaitable callable yielding dictionaries
            send: An awaitable callable taking a single dictionary as argument.
        """
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)

        if not isinstance(scope["app"], FastAPI):
            return await self.app(scope, receive, send)

        # On a mounted app, the middleware of the app that mounts it has
        # matched the route with the mount's path in front, and this one can't.
        if context.get():
            return await self.app(scope, receive, send)

        fastapi_app = scope["app"]
        info = _get_fastapi_info(fastapi_app, scope)
        token = context.set(info)

        try:
            await self.app(scope, receive, send)
        finally:
            context.reset(token)


def _get_fastapi_info(fastapi_app: FastAPI, scope) -> dict:
    info = {
        "framework": 'fastapi:%s' % fastapi.__version__,
        "app_name": fastapi_app.title,
    }
    # A websocket scope has no method.
    if scope.get("method"):
        info["method"] = scope["method"]

    route = _get_fastapi_route(fastapi_app.router.routes, scope)
    if route:
        info["route"], name = route
        if name:
            info["controller"] = name

    return info


def _get_fastapi_route(routes, scope, prefix=""):
    """The full path and the name of the route the request reaches, or None."""
    for route in _matchable(routes):
        match, child_scope = route.matches(scope)
        if match != Match.FULL:
            continue
        # A Mount matches every path under its own and hands the rest to the
        # app it mounts: the route is the one that app matches, behind the
        # Mount's path. An app with no routes, such as StaticFiles, has none.
        mounted = getattr(route, "routes", None)
        if mounted is not None:
            return _get_fastapi_route(mounted, {**scope, **child_scope}, prefix + (getattr(route, "path", "") or ""))
        # A route class of another library may have no path.
        path = getattr(route, "path", None)
        return (prefix + path, getattr(route, "name", None)) if path else None
    return None


def _matchable(routes):
    """
    The routes as the router matches them. Since FastAPI 0.137, include_router()
    adds one node for the router it includes, with no path of its own.
    """
    if iter_route_contexts is not None:
        return iter_route_contexts(routes)
    # FastAPI 0.137.0 and 0.137.1 nest them without the public helper.
    return [
        candidate
        for route in routes
        for candidate in (route.effective_route_contexts() if hasattr(route, "effective_route_contexts") else [route])
    ]
