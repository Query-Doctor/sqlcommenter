<?php

namespace QueryDoctor\SqlCommenter\Doctrine\Tests\EndToEnd;

use Doctrine\Bundle\DoctrineBundle\DoctrineBundle;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\DriverManager;
use PHPUnit\Framework\TestCase;
use QueryDoctor\SqlCommenter\Doctrine\Middleware;
use ReflectionMethod;
use Symfony\Bundle\FrameworkBundle\FrameworkBundle;
use Symfony\Bundle\FrameworkBundle\Kernel\MicroKernelTrait;
use Symfony\Component\DependencyInjection\Loader\Configurator\ContainerConfigurator;
use Symfony\Component\Filesystem\Filesystem;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\HttpKernelInterface;
use Symfony\Component\HttpKernel\Kernel;
use Symfony\Component\HttpKernel\KernelEvents;
use Symfony\Component\Routing\Loader\Configurator\RoutingConfigurator;

/**
 * A Symfony app with DoctrineBundle, the middleware registered as the README says, handling
 * requests on parameterized routes: every statement a request sends names the route's path
 * pattern and the request's method.
 *
 * Needs a Postgres with pg_stat_statements loaded, named in SQLCOMMENTER_PG as
 * `user:password@host:port/db`; without it these tests are skipped,
 * or fail when SQLCOMMENTER_REQUIRE_PG is set.
 */
final class SymfonyRequestTest extends TestCase
{
    use NeedsPostgres;
    use ReadsTags;

    private static ?SqlcKernel $kernel = null;
    /** Reads pg_stat_statements without tagging its own statements. */
    private static ?Connection $reader = null;

    public static function setUpBeforeClass(): void
    {
        $target = getenv('SQLCOMMENTER_PG');
        if (!$target) {
            return;
        }
        $url = parse_url('pgsql://' . $target);
        $params = [
            'driver' => 'pdo_pgsql',
            'host' => $url['host'],
            'port' => $url['port'] ?? 5432,
            'dbname' => ltrim($url['path'], '/'),
            'user' => urldecode($url['user']),
            'password' => urldecode($url['pass'] ?? ''),
        ];
        self::$reader = DriverManager::getConnection($params);
        self::$reader->executeStatement('DROP TABLE IF EXISTS sqlc_route_purchase');
        self::$reader->executeStatement('CREATE TABLE sqlc_route_purchase (id int PRIMARY KEY, buyer text NOT NULL)');
        self::$reader->insert('sqlc_route_purchase', ['id' => 1, 'buyer' => 'a']);
        // A kernel that isn't in debug reuses whatever container it finds, even one built
        // against other dependencies, so each run starts from an empty directory.
        (new Filesystem())->remove(SqlcKernel::directory());
        self::$kernel = new SqlcKernel($params);
        self::$kernel->boot();
    }

    public static function tearDownAfterClass(): void
    {
        self::$kernel?->shutdown();
        (new Filesystem())->remove(SqlcKernel::directory());
    }

    protected function setUp(): void
    {
        if (self::$kernel === null) {
            $this->skipWithoutPostgres();
        }
        // pg_stat_statements keeps one text per queryid, and comments don't change the
        // queryid, so without a reset an earlier test's text could stand in for this one's.
        self::$reader->executeQuery('SELECT pg_stat_statements_reset()');
    }

    private static function handle(string $method, string $path, array $server = []): Response
    {
        $response = self::send($method, $path, $server);
        self::assertSame(200, $response->getStatusCode());
        self::assertSame('a', $response->getContent());
        return $response;
    }

    /** Handles the request as a front controller does, with errors turned into responses. */
    private static function send(string $method, string $path, array $server = []): Response
    {
        $request = Request::create($path, $method, server: $server);
        $response = self::$kernel->handle($request);
        self::$kernel->terminate($request, $response);
        return $response;
    }

    /** The statement Postgres stored for EarlyLookup, which runs before the router on every request. */
    private static function earlySql(): string
    {
        $rows = self::$reader->fetchFirstColumn(
            "SELECT query FROM pg_stat_statements WHERE query LIKE 'SELECT count(*) FROM sqlc_route_purchase%'",
        );
        self::assertCount(1, $rows, json_encode($rows));
        fwrite(STDERR, "\nstored: {$rows[0]}\n");
        return $rows[0];
    }

    /** The early statement's tags, with its call site checked and left out. */
    private static function earlyTags(): array
    {
        $tags = self::readTags(self::earlySql());
        $line = (new ReflectionMethod(EarlyLookup::class, '__invoke'))->getStartLine() + 2;
        self::assertSame([__FILE__, $line], self::callSite($tags['file']));
        self::assertSame('EarlyLookup.__invoke', $tags['func_name']);
        unset($tags['file'], $tags['func_name']);
        return $tags;
    }

    /** The tags Postgres stored for PurchaseLookup's one statement. */
    private static function lookupTags(): array
    {
        $rows = self::$reader->fetchFirstColumn(
            "SELECT query FROM pg_stat_statements WHERE query LIKE '%FROM sqlc_route_purchase WHERE id%' AND query NOT LIKE '%pg_stat_statements%'",
        );
        self::assertCount(1, $rows, json_encode($rows));
        fwrite(STDERR, "\nstored: {$rows[0]}\n");
        $tags = self::readTags($rows[0]);
        $line = (new ReflectionMethod(PurchaseLookup::class, 'buyer'))->getStartLine() + 2;
        self::assertSame([__FILE__, $line], self::callSite($tags['file']));
        self::assertSame('PurchaseLookup.buyer', $tags['func_name']);
        return $tags;
    }

    public function testAQueryFromARouteHandlerNamesTheRoutePatternAndMethod(): void
    {
        self::handle('GET', '/purchases/1');

        $tags = self::lookupTags();
        // The route is declared as `/purchases/{id<\d+>}`; its path drops the inline requirement.
        $this->assertSame('/purchases/{id}', $tags['route']);
        $this->assertSame('GET', $tags['method']);
        // The patterns were kept for the next request's router.
        $this->assertTrue(self::$kernel->getContainer()->get('cache.system')->hasItem('query_doctor.sqlcommenter.route_paths'));
    }

    public function testAListenerThatRunsBeforeTheRouterNamesTheMethodAlone(): void
    {
        self::handle('GET', '/purchases/1');

        $this->assertSame(['db_driver' => 'doctrine', 'method' => 'GET'], self::earlyTags());
        $this->assertSame('/purchases/{id}', self::lookupTags()['route']);
    }

    public function testARequestNoRouteMatchedSendsNothingOfItsUrl(): void
    {
        $this->assertSame(404, self::send('GET', '/reset-password/abc123?token=s3cret')->getStatusCode());

        $sql = self::earlySql();
        $this->assertStringNotContainsString('abc123', $sql);
        $this->assertStringNotContainsString('s3cret', $sql);
        $this->assertSame(['db_driver' => 'doctrine', 'method' => 'GET'], self::earlyTags());
    }

    public function testAMethodOverrideSymfonyRejectsDoesNotStopAStatementSentBeforeTheRouter(): void
    {
        $response = self::send('POST', '/purchases/1', ['HTTP_X_HTTP_METHOD_OVERRIDE' => 'no-such']);

        $this->assertSame(400, $response->getStatusCode());
        $this->assertSame(['db_driver' => 'doctrine'], self::earlyTags());
    }

    public function testOneCallSiteReachedFromTwoRoutesNamesEachRoute(): void
    {
        self::handle('GET', '/purchases/1');
        $tags = self::lookupTags();
        $this->assertSame('/purchases/{id}', $tags['route']);
        $this->assertSame('GET', $tags['method']);

        self::$reader->executeQuery('SELECT pg_stat_statements_reset()');
        self::handle('POST', '/buyers/a/purchases/1');
        $tags = self::lookupTags();
        $this->assertSame('/buyers/{buyer}/purchases/{id}', $tags['route']);
        $this->assertSame('POST', $tags['method']);
    }

    public function testAMethodOverrideThatIsNoHttpMethodIsLeftOut(): void
    {
        // A route declared without `methods` matches whatever method Symfony reads.
        self::handle('POST', '/any/purchases/1', ['HTTP_X_HTTP_METHOD_OVERRIDE' => 'SECRET']);

        $tags = self::lookupTags();
        $this->assertSame('/any/purchases/{id}', $tags['route']);
        $this->assertArrayNotHasKey('method', $tags);
    }

    public function testAMethodOverrideThatIsAnHttpMethodIsSent(): void
    {
        self::handle('POST', '/any/purchases/1', ['HTTP_X_HTTP_METHOD_OVERRIDE' => 'PATCH']);

        $this->assertSame('PATCH', self::lookupTags()['method']);
    }

    public function testARouteInAPrefixedCollectionNamesTheWholePattern(): void
    {
        self::handle('GET', '/api/v2/purchases/1');

        $this->assertSame('/api/{version}/purchases/{id}', self::lookupTags()['route']);
    }

    public function testASubRequestNamesTheRouteOfTheMainRequest(): void
    {
        // The controller forwards to a sub-request that carries a `_route` of its own.
        self::handle('GET', '/forwarded/purchases/1');

        $tags = self::lookupTags();
        $this->assertSame('/forwarded/purchases/{id}', $tags['route']);
        $this->assertSame('GET', $tags['method']);
    }

    // No test sends two requests at once: a PHP-FPM worker handles one request at a time, so
    // two requests never share a process. Long-running servers such as Octane are not tested.

    public function testAQueryOutsideARequestNamesNoRoute(): void
    {
        // Run after a request too: the request stack is empty again once it is handled.
        self::handle('GET', '/purchases/1');
        self::$reader->executeQuery('SELECT pg_stat_statements_reset()');

        $this->assertSame('a', self::$kernel->getContainer()->get(PurchaseLookup::class)->buyer(1));

        $tags = self::lookupTags();
        $this->assertArrayNotHasKey('route', $tags);
        $this->assertArrayNotHasKey('method', $tags);
    }
}

final class SqlcKernel extends Kernel
{
    use MicroKernelTrait;

    public function __construct(private readonly array $database)
    {
        parent::__construct('test', false);
    }

    public static function directory(): string
    {
        return sys_get_temp_dir() . '/sqlc-symfony-kernel';
    }

    public function registerBundles(): iterable
    {
        return [new FrameworkBundle(), new DoctrineBundle()];
    }

    public function getCacheDir(): string
    {
        return self::directory() . '/cache';
    }

    public function getLogDir(): string
    {
        return self::directory() . '/log';
    }

    protected function configureContainer(ContainerConfigurator $container): void
    {
        $container->extension('framework', [
            'secret' => 'sqlc',
            'test' => true,
            'http_method_override' => false,
            'handle_all_throwables' => true,
            'php_errors' => ['log' => true],
            'router' => ['utf8' => true],
        ]);
        $container->extension('doctrine', ['dbal' => $this->database + ['server_version' => '17']]);

        $services = $container->services();
        // The README's setup.
        $services->set(Middleware::class)->autowire()->tag('doctrine.middleware');
        $services = $services->defaults()->autowire();
        $services->set(PurchaseLookup::class)->public();
        // Above the router's priority of 32, as a listener that loads something for every request.
        $services->set(EarlyLookup::class)->tag('kernel.event_listener', ['event' => KernelEvents::REQUEST, 'priority' => 64]);
        $services->set(PurchaseController::class)->public()->tag('controller.service_arguments');
    }

    protected function configureRoutes(RoutingConfigurator $routes): void
    {
        $routes->add('purchase_show', '/purchases/{id<\d+>}')
            ->controller([PurchaseController::class, 'show'])->methods(['GET']);
        $routes->add('buyer_purchase_show', '/buyers/{buyer}/purchases/{id}')
            ->controller([PurchaseController::class, 'showForBuyer'])->methods(['POST']);
        $routes->add('any_purchase_show', '/any/purchases/{id}')
            ->controller([PurchaseController::class, 'show']);
        $routes->collection('api_')->prefix('/api/{version}')
            ->add('purchase_show', '/purchases/{id}')
            ->controller([PurchaseController::class, 'show'])->methods(['GET']);
        $routes->add('forwarded_purchase_show', '/forwarded/purchases/{id}')
            ->controller([PurchaseController::class, 'forward'])->methods(['GET']);
    }
}

final class PurchaseLookup
{
    public function __construct(private readonly Connection $connection)
    {
    }

    public function buyer(int $purchase): string
    {
        return $this->connection->fetchOne('SELECT buyer FROM sqlc_route_purchase WHERE id = ?', [$purchase]);
    }
}

final class EarlyLookup
{
    public function __construct(private readonly Connection $connection)
    {
    }

    public function __invoke(RequestEvent $event): void
    {
        $this->connection->fetchOne('SELECT count(*) FROM sqlc_route_purchase');
    }
}

final class PurchaseController
{
    public function __construct(
        private readonly PurchaseLookup $lookup,
        private readonly HttpKernelInterface $kernel,
    ) {
    }

    public function forward(Request $request, int $id): Response
    {
        $attributes = ['_controller' => [self::class, 'show'], '_route' => 'purchase_show', 'id' => $id];
        return $this->kernel->handle($request->duplicate([], null, $attributes), HttpKernelInterface::SUB_REQUEST);
    }

    public function show(int $id): Response
    {
        return new Response($this->lookup->buyer($id));
    }

    public function showForBuyer(string $buyer, int $id): Response
    {
        return new Response($this->lookup->buyer($id));
    }
}
