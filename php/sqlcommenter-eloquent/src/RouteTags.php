<?php

namespace QueryDoctor\SqlCommenter\Eloquent;

use Illuminate\Container\Container;
use Illuminate\Contracts\Http\Kernel as HttpKernel;
use Illuminate\Http\Request;
use Illuminate\Routing\Route;
use Symfony\Component\HttpFoundation\Exception\SuspiciousOperationException;

/** The route and method of the request the app is handling, read when a statement is sent. */
final class RouteTags
{
    /**
     * The methods HTTP defines (RFC 9110, and PATCH). The method of a request no route matched
     * is whatever word in capitals came on the request line or in a `_method` field, so any
     * other word is the client's text.
     */
    private const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'CONNECT', 'TRACE'];

    /** @return array{method?: string, route?: string} */
    public static function current(): array
    {
        $container = Container::getInstance();
        if (!$container->bound('request')) {
            return [];
        }
        $request = $container->make('request');
        if (!$request instanceof Request) {
            return [];
        }
        $route = $request->route();
        if ($route instanceof Route) {
            // Laravel stores `users/{user}`; the other integrations send `/users/:id`-style
            // patterns with the leading slash, and so does OpenTelemetry's `http.route`.
            $tags = ['route' => '/' . ltrim($route->uri(), '/')];
            $method = self::method($request);
            return $method === null ? $tags : ['method' => $method, ...$tags];
        }
        // Console commands and queue workers get a stand-in GET request that no route matched.
        // Only the HTTP kernel tells a request before routing, or one no route matched, apart.
        if (!self::handlingARequest($container)) {
            return [];
        }
        // The router reads the method of a request it has not matched yet. Reading it first
        // would keep the method Laravel falls back to when it rejects a `_method`, and the
        // router would then match that instead of answering 400, so a copy is read.
        $method = self::method(clone $request);
        return $method === null ? [] : ['method' => $method];
    }

    /** True from the HTTP kernel's `handle()` to the end of its `terminate()`. */
    private static function handlingARequest(Container $container): bool
    {
        // Asking an unresolved container for the kernel would build one in a console process.
        if (!$container->resolved(HttpKernel::class)) {
            return false;
        }
        $kernel = $container->make(HttpKernel::class);
        return method_exists($kernel, 'requestStartedAt') && $kernel->requestStartedAt() !== null;
    }

    private static function method(Request $request): ?string
    {
        try {
            $method = $request->getMethod();
        } catch (SuspiciousOperationException) {
            // A `_method` such as `no-such`, which Laravel answers with a 400. A statement sent
            // before then would fail instead of going out.
            return null;
        }
        return in_array($method, self::METHODS, true) ? $method : null;
    }
}
