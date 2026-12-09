<?php

namespace QueryDoctor\SqlCommenter\Doctrine;

use Psr\Cache\CacheItemPoolInterface;
use Symfony\Component\HttpFoundation\Exception\SuspiciousOperationException;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\RequestStack;
use Symfony\Component\Routing\RouterInterface;

/** The route and method of the request a Symfony app is handling, read when a statement is sent. */
final class RouteTags
{
    private const CACHE_KEY = 'query_doctor.sqlcommenter.route_paths';

    /**
     * The methods HTTP defines (RFC 9110, and PATCH). Symfony accepts any word of capital
     * letters as the method, from the request line or from an `X-HTTP-Method-Override` header,
     * and a route declared without `methods` matches it, so any other word is the client's text.
     */
    private const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'CONNECT', 'TRACE'];

    /** @var array<string, string>|null route name => path pattern */
    private ?array $paths = null;

    public function __construct(
        private readonly RequestStack $requestStack,
        private readonly RouterInterface $router,
        private readonly ?CacheItemPoolInterface $cache = null,
    ) {
    }

    /** @return array{method?: string, route?: string} */
    public function current(): array
    {
        // The main request, not a sub-request: `route` names the URL the client asked for.
        $request = $this->requestStack->getMainRequest();
        if ($request === null) {
            return [];
        }
        // A listener that runs before the router, and a request no route matched, have no `_route`.
        $name = $request->attributes->get('_route');
        $path = is_string($name) ? ($this->paths()[$name] ?? null) : null;
        $tags = [];
        // The router has read the method of a request it matched. Reading it first would keep the
        // method Symfony falls back to when it rejects an override, and the router would then
        // answer 405 instead of 400, so a request it has not matched is read from a copy.
        $method = self::method($path === null ? clone $request : $request);
        if ($method !== null) {
            $tags['method'] = $method;
        }
        if ($path !== null) {
            $tags['route'] = $path;
        }
        return $tags;
    }

    private static function method(Request $request): ?string
    {
        try {
            $method = $request->getMethod();
        } catch (SuspiciousOperationException) {
            // An override such as `X-HTTP-Method-Override: no-such`, which the router answers
            // with a 400. A statement sent before then would fail instead of going out.
            return null;
        }
        return in_array($method, self::METHODS, true) ? $method : null;
    }

    /**
     * Symfony keeps only the route's name on the request. The pattern is in the route
     * collection, which the router builds by loading every routing file and controller
     * attribute again on each new router, so once per request under PHP-FPM. The cache keeps
     * the names and patterns across requests.
     *
     * @return array<string, string>
     */
    private function paths(): array
    {
        if ($this->paths !== null) {
            return $this->paths;
        }
        $item = $this->cache?->getItem(self::CACHE_KEY);
        if ($item !== null && $item->isHit()) {
            return $this->paths = $item->get();
        }
        $paths = [];
        foreach ($this->router->getRouteCollection()->all() as $name => $route) {
            $paths[$name] = $route->getPath();
        }
        if ($item !== null) {
            $this->cache->save($item->set($paths));
        }
        return $this->paths = $paths;
    }
}
