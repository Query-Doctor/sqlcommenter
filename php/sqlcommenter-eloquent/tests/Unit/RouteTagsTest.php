<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Tests\Unit;

use Illuminate\Container\Container;
use Illuminate\Http\Request;
use Illuminate\Routing\Route;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use QueryDoctor\SqlCommenter\Eloquent\RouteTags;

final class RouteTagsTest extends TestCase
{
    private ?Container $saved;

    protected function setUp(): void
    {
        $this->saved = (new \ReflectionProperty(Container::class, 'instance'))->getValue();
        Container::setInstance(new Container());
    }

    protected function tearDown(): void
    {
        Container::setInstance($this->saved);
    }

    private static function bindRequest(string $method, ?Route $route): void
    {
        $request = Request::create('/whatever', $method);
        $request->setRouteResolver(fn () => $route);
        Container::getInstance()->instance('request', $request);
    }

    public static function uris(): iterable
    {
        yield 'nested' => ['users/{user}/posts/{post?}', '/users/{user}/posts/{post?}'];
        yield 'root' => ['/', '/'];
    }

    #[DataProvider('uris')]
    public function testTheRouteIsItsUriWithALeadingSlash(string $uri, string $route): void
    {
        self::bindRequest('PATCH', new Route(['PATCH'], $uri, fn () => null));

        $this->assertSame(['method' => 'PATCH', 'route' => $route], RouteTags::current());
    }

    public function testARequestNoRouteMatchedOutsideTheHttpKernelNamesNothing(): void
    {
        // As in an artisan command: a request is bound, but no HTTP kernel is handling it.
        self::bindRequest('GET', null);

        $this->assertSame([], RouteTags::current());
    }

    public function testNoRequestNamesNothing(): void
    {
        $this->assertSame([], RouteTags::current());
    }
}
