<?php

namespace QueryDoctor\SqlCommenter\Doctrine\Tests\Unit;

use PHPUnit\Framework\TestCase;
use QueryDoctor\SqlCommenter\Doctrine\RouteTags;
use Symfony\Component\Cache\Adapter\ArrayAdapter;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\RequestStack;
use Symfony\Component\Routing\RequestContext;
use Symfony\Component\Routing\Route;
use Symfony\Component\Routing\RouteCollection;
use Symfony\Component\Routing\RouterInterface;

final class RouteTagsTest extends TestCase
{
    private CountingRouter $router;

    protected function setUp(): void
    {
        $this->router = new CountingRouter();
    }

    private static function stack(?string $routeName, string $method = 'GET'): RequestStack
    {
        $stack = new RequestStack();
        $request = Request::create('/purchases/1', $method);
        if ($routeName !== null) {
            $request->attributes->set('_route', $routeName);
        }
        $stack->push($request);
        return $stack;
    }

    public function testARoutedRequestNamesItsPathPatternAndMethod(): void
    {
        $tags = new RouteTags(self::stack('purchase_show', 'PUT'), $this->router);

        $this->assertSame(['method' => 'PUT', 'route' => '/purchases/{id}'], $tags->current());
    }

    public function testASubRequestNamesTheMainRequestsRoute(): void
    {
        $stack = self::stack('purchase_show');
        $fragment = Request::create('/_fragment', 'GET');
        $fragment->attributes->set('_route', 'other');
        $stack->push($fragment);

        $this->assertSame(['method' => 'GET', 'route' => '/purchases/{id}'], (new RouteTags($stack, $this->router))->current());
    }

    public function testNoRequestNamesNothing(): void
    {
        $this->assertSame([], (new RouteTags(new RequestStack(), $this->router))->current());
    }

    public function testARequestNoRouteMatchedOrAnUnknownRouteNamesTheMethodAlone(): void
    {
        $this->assertSame(['method' => 'GET'], (new RouteTags(self::stack(null), $this->router))->current());
        $this->assertSame(['method' => 'GET'], (new RouteTags(self::stack('gone'), $this->router))->current());
    }

    public function testWithoutACacheEachInstanceLoadsTheRoutesOnce(): void
    {
        $tags = new RouteTags(self::stack('purchase_show'), $this->router);
        $tags->current();
        $tags->current();
        (new RouteTags(self::stack('purchase_show'), $this->router))->current();

        $this->assertSame(2, $this->router->loads);
    }

    public function testWithACacheTheRoutesAreLoadedOnceAcrossInstances(): void
    {
        // Under PHP-FPM every request builds a new router and a new RouteTags.
        $cache = new ArrayAdapter();
        (new RouteTags(self::stack('purchase_show'), $this->router, $cache))->current();
        $next = new CountingRouter();
        $tags = new RouteTags(self::stack('purchase_show', 'DELETE'), $next, $cache);

        $this->assertSame(['method' => 'DELETE', 'route' => '/purchases/{id}'], $tags->current());
        $this->assertSame([1, 0], [$this->router->loads, $next->loads]);
    }
}

final class CountingRouter implements RouterInterface
{
    public int $loads = 0;

    public function getRouteCollection(): RouteCollection
    {
        $this->loads++;
        $routes = new RouteCollection();
        $routes->add('purchase_show', new Route('/purchases/{id<\d+>}'));
        $routes->add('other', new Route('/other'));
        return $routes;
    }

    public function setContext(RequestContext $context): void
    {
    }

    public function getContext(): RequestContext
    {
        return new RequestContext();
    }

    public function generate(string $name, array $parameters = [], int $referenceType = self::ABSOLUTE_PATH): string
    {
        return '';
    }

    public function match(string $pathinfo): array
    {
        return [];
    }
}
