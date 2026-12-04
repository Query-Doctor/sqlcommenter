<?php

namespace QueryDoctor\SqlCommenter\Eloquent;

use Illuminate\Container\Container;
use Illuminate\Http\Request;
use Illuminate\Routing\Route;

/** The route and method of the request the app is handling, read when a statement is sent. */
final class RouteTags
{
    /** @return array{method?: string, route?: string} */
    public static function current(): array
    {
        $container = Container::getInstance();
        if (!$container->bound('request')) {
            return [];
        }
        $request = $container->make('request');
        // Console commands and queue workers get a stand-in GET request that no route
        // matched, so a matched route is what tells a request apart from them.
        $route = $request instanceof Request ? $request->route() : null;
        if (!$route instanceof Route) {
            return [];
        }
        // Laravel stores `users/{user}`; the other integrations send `/users/:id`-style
        // patterns with the leading slash, and so does OpenTelemetry's `http.route`.
        return ['method' => $request->getMethod(), 'route' => '/' . ltrim($route->uri(), '/')];
    }
}
