<?php

namespace QueryDoctor\SqlCommenter\Doctrine;

use Doctrine\DBAL\Driver as DriverInterface;
use Doctrine\DBAL\Driver\Middleware as MiddlewareInterface;
use Psr\Cache\CacheItemPoolInterface;
use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\HttpFoundation\RequestStack;
use Symfony\Component\Routing\RouterInterface;

/**
 * Tags every statement a DBAL connection sends: the ORM's, DQL and the query builder's
 * included, since all of them reach the driver through DBAL.
 */
final class Middleware implements MiddlewareInterface
{
    private readonly ?RouteTags $routeTags;

    /**
     * Symfony's autowiring passes the request stack and the router, and a statement sent while
     * a routed request is handled also names its route and method. Without both, it names neither.
     *
     * @param CacheItemPoolInterface|null $routeCache keeps route patterns across requests; unused
     *     in debug, where routes change without the container, and so the pool, being rebuilt
     */
    public function __construct(
        ?RequestStack $requestStack = null,
        ?RouterInterface $router = null,
        #[Autowire(service: 'cache.system')]
        ?CacheItemPoolInterface $routeCache = null,
        #[Autowire('%kernel.debug%')]
        bool $debug = false,
    ) {
        $this->routeTags = $requestStack !== null && $router !== null
            ? new RouteTags($requestStack, $router, $debug ? null : $routeCache)
            : null;
    }

    public function wrap(DriverInterface $driver): DriverInterface
    {
        return new Driver($driver, $this->routeTags);
    }
}
