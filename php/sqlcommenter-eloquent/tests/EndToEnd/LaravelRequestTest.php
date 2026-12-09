<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Tests\EndToEnd;

use Closure;
use Illuminate\Contracts\Http\Kernel;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Orchestra\Testbench\TestCase;
use QueryDoctor\SqlCommenter\Eloquent\SqlCommenterServiceProvider;
use ReflectionMethod;

/**
 * A Laravel app, booted by Testbench, handling requests on parameterized routes: every
 * statement a request sends names the route's pattern and the request's method.
 *
 * Needs a Postgres with pg_stat_statements loaded, named in SQLCOMMENTER_PG as
 * `user:password@host:port/db`; without it these tests are skipped,
 * or fail when SQLCOMMENTER_REQUIRE_PG is set.
 */
final class LaravelRequestTest extends TestCase
{
    use NeedsPostgres;
    use ReadsTags;

    private static bool $tablesCreated = false;

    protected function setUp(): void
    {
        if (!getenv('SQLCOMMENTER_PG')) {
            $this->skipWithoutPostgres();
        }
        parent::setUp();
        if (!self::$tablesCreated) {
            DB::statement('DROP TABLE IF EXISTS sqlc_route_purchase');
            DB::statement('CREATE TABLE sqlc_route_purchase (id int PRIMARY KEY, buyer text NOT NULL)');
            DB::table('sqlc_route_purchase')->insert(['id' => 1, 'buyer' => 'a']);
            self::$tablesCreated = true;
        }
        // Global middleware runs before the router matches a route.
        $this->app->make(Kernel::class)->pushMiddleware(EarlyLookup::class);
        self::resetStatements();
    }

    protected function getPackageProviders($app): array
    {
        return [SqlCommenterServiceProvider::class];
    }

    protected function defineEnvironment($app): void
    {
        $url = parse_url('pgsql://' . getenv('SQLCOMMENTER_PG'));
        $app['config']->set('database.default', 'sqlc');
        $app['config']->set('database.connections.sqlc', [
            'driver' => 'pgsql',
            'host' => $url['host'],
            'port' => $url['port'] ?? 5432,
            'database' => ltrim($url['path'], '/'),
            'username' => urldecode($url['user']),
            'password' => urldecode($url['pass'] ?? ''),
        ]);
    }

    protected function defineRoutes($router): void
    {
        $router->get('/purchases/{purchase}', [PurchaseController::class, 'show']);
        $router->post('/buyers/{buyer}/purchases/{purchase}', [PurchaseController::class, 'showForBuyer']);
        $router->prefix('api/{version}')->group(function ($router): void {
            $router->prefix('shop')->group(function ($router): void {
                $router->get('/purchases/{purchase}', [PurchaseController::class, 'showForVersion']);
            });
        });
    }

    private static function resetStatements(): void
    {
        // pg_stat_statements keeps one text per queryid, and comments don't change the
        // queryid, so without a reset an earlier test's text could stand in for this one's.
        DB::select('SELECT pg_stat_statements_reset()');
    }

    /** The tags Postgres stored for PurchaseLookup's one statement. */
    private static function lookupTags(): array
    {
        $rows = DB::select(
            "SELECT query FROM pg_stat_statements WHERE query LIKE '%from \"sqlc_route_purchase\" where \"id\"%' AND query NOT LIKE '%pg_stat_statements%'",
        );
        self::assertCount(1, $rows, json_encode($rows));
        fwrite(STDERR, "\nstored: {$rows[0]->query}\n");
        $tags = self::readTags($rows[0]->query);
        $line = (new ReflectionMethod(PurchaseLookup::class, 'buyer'))->getStartLine() + 2;
        self::assertSame([__FILE__, $line], self::callSite($tags['file']));
        self::assertSame('PurchaseLookup.buyer', $tags['func_name']);
        return $tags;
    }

    /** The statement Postgres stored for EarlyLookup, which runs on every request. */
    private static function earlySql(): string
    {
        $rows = DB::select(
            "SELECT query FROM pg_stat_statements WHERE query LIKE 'select count(*) as %from \"sqlc_route_purchase\"%'",
        );
        self::assertCount(1, $rows, json_encode($rows));
        fwrite(STDERR, "\nstored: {$rows[0]->query}\n");
        return $rows[0]->query;
    }

    /** The early statement's tags, with its call site checked and left out. */
    private static function earlyTags(): array
    {
        $tags = self::readTags(self::earlySql());
        $line = (new ReflectionMethod(EarlyLookup::class, 'handle'))->getStartLine() + 2;
        self::assertSame([__FILE__, $line], self::callSite($tags['file']));
        self::assertSame('EarlyLookup.handle', $tags['func_name']);
        unset($tags['file'], $tags['func_name']);
        return $tags;
    }

    public function testAQueryFromARouteHandlerNamesTheRoutePatternAndMethod(): void
    {
        $this->get('/purchases/1')->assertOk()->assertSee('a');

        $tags = self::lookupTags();
        $this->assertSame('/purchases/{purchase}', $tags['route']);
        $this->assertSame('GET', $tags['method']);
    }

    public function testAGlobalMiddlewareNamesTheMethodAlone(): void
    {
        $this->get('/purchases/1')->assertOk();

        $this->assertSame(['db_driver' => 'eloquent', 'method' => 'GET'], self::earlyTags());
        $this->assertSame('/purchases/{purchase}', self::lookupTags()['route']);
    }

    public function testARequestNoRouteMatchedSendsNothingOfItsUrl(): void
    {
        $this->get('/reset-password/abc123?token=s3cret')->assertNotFound();

        $sql = self::earlySql();
        $this->assertStringNotContainsString('abc123', $sql);
        $this->assertStringNotContainsString('s3cret', $sql);
        $this->assertSame(['db_driver' => 'eloquent', 'method' => 'GET'], self::earlyTags());

        // Once the kernel has terminated the request, a statement names nothing of it.
        PurchaseLookup::buyer(1);
        $tags = self::lookupTags();
        $this->assertArrayNotHasKey('route', $tags);
        $this->assertArrayNotHasKey('method', $tags);
    }

    public function testAMethodFieldThatIsNoHttpMethodIsLeftOut(): void
    {
        $this->post('/reset-password/abc123?_method=SECRET')->assertNotFound();

        $this->assertSame(['db_driver' => 'eloquent'], self::earlyTags());
    }

    public function testAMethodFieldLaravelRejectsDoesNotStopAStatementSentBeforeRouting(): void
    {
        $this->post('/buyers/a/purchases/1?_method=no-such')->assertBadRequest();

        $this->assertSame(['db_driver' => 'eloquent'], self::earlyTags());
    }

    public function testARouteInNestedPrefixedGroupsNamesTheWholePattern(): void
    {
        $this->get('/api/v2/shop/purchases/1')->assertOk();

        $this->assertSame('/api/{version}/shop/purchases/{purchase}', self::lookupTags()['route']);
    }

    public function testTheFallbackRouteIsNamedByItsPlaceholder(): void
    {
        $this->app['router']->fallback(fn () => PurchaseLookup::buyer(1));

        $this->get('/reset-password/abc123?token=s3cret')->assertOk();

        $this->assertStringNotContainsString('abc123', self::earlySql());
        $tags = self::lookupTags();
        $this->assertSame('/{fallbackPlaceholder}', $tags['route']);
        $this->assertSame('GET', $tags['method']);
    }

    public function testOneCallSiteReachedFromTwoRoutesNamesEachRoute(): void
    {
        $this->get('/purchases/1')->assertOk();
        $tags = self::lookupTags();
        $this->assertSame('/purchases/{purchase}', $tags['route']);
        $this->assertSame('GET', $tags['method']);

        self::resetStatements();
        $this->post('/buyers/a/purchases/1')->assertOk();
        $tags = self::lookupTags();
        $this->assertSame('/buyers/{buyer}/purchases/{purchase}', $tags['route']);
        $this->assertSame('POST', $tags['method']);
    }

    // No test sends two requests at once: a PHP-FPM worker handles one request at a time, so
    // two requests never share a process. Long-running servers such as Octane are not tested.

    public function testAQueryOutsideARequestNamesNoRoute(): void
    {
        $this->assertSame('a', PurchaseLookup::buyer(1));

        $tags = self::lookupTags();
        $this->assertArrayNotHasKey('route', $tags);
        $this->assertArrayNotHasKey('method', $tags);
    }

    public function testAQueryFromAnArtisanCommandNamesNoRoute(): void
    {
        // Laravel binds a stand-in GET request for console commands and queue workers.
        Artisan::command('sqlc:buyer', function (): void {
            PurchaseLookup::buyer(1);
        });
        $this->artisan('sqlc:buyer')->assertExitCode(0);

        $tags = self::lookupTags();
        $this->assertArrayNotHasKey('route', $tags);
        $this->assertArrayNotHasKey('method', $tags);
    }
}

final class PurchaseLookup
{
    public static function buyer(int $purchase): string
    {
        return DB::table('sqlc_route_purchase')->where('id', $purchase)->value('buyer');
    }
}

final class EarlyLookup
{
    public function handle(Request $request, Closure $next): mixed
    {
        DB::table('sqlc_route_purchase')->count();
        return $next($request);
    }
}

final class PurchaseController
{
    public function show(string $purchase): string
    {
        return PurchaseLookup::buyer((int) $purchase);
    }

    public function showForVersion(string $version, string $purchase): string
    {
        return PurchaseLookup::buyer((int) $purchase);
    }

    public function showForBuyer(string $buyer, string $purchase): string
    {
        return PurchaseLookup::buyer((int) $purchase);
    }
}
