<?php

namespace QueryDoctor\SqlCommenter\Doctrine\Tests\EndToEnd;

use Composer\InstalledVersions;
use Fiber;
use Generator;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\Common\Collections\Collection;
use Doctrine\DBAL\Driver as DbalDriver;
use Doctrine\DBAL\Driver\Connection as DriverConnection;
use Doctrine\DBAL\Driver\Middleware as DriverMiddleware;
use Doctrine\DBAL\Driver\Middleware\AbstractConnectionMiddleware;
use Doctrine\DBAL\Driver\Middleware\AbstractDriverMiddleware;
use Doctrine\DBAL\Driver\Result;
use Doctrine\DBAL\Driver\Statement;
use Doctrine\DBAL\Configuration as DbalConfiguration;
use Doctrine\DBAL\Connection;
use Doctrine\DBAL\DriverManager;
use Doctrine\ORM\Configuration;
use Doctrine\ORM\EntityManager;
use Doctrine\ORM\Mapping as ORM;
use Doctrine\ORM\Mapping\Driver\AttributeDriver;
use Doctrine\ORM\Query\ResultSetMapping;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Psr\Cache\CacheItemPoolInterface;
use QueryDoctor\SqlCommenter\Doctrine\Comments;
use QueryDoctor\SqlCommenter\Doctrine\Middleware;
use ReflectionClass;
use ReflectionMethod;
use SensitiveParameter;
use Symfony\Component\Cache\Adapter\ArrayAdapter;
use Symfony\Component\VarExporter\LazyGhostTrait;

/**
 * End to end: the comment reaches Postgres and Query Doctor reads the call site from it.
 *
 * Needs a Postgres with pg_stat_statements loaded. Set SQLCOMMENTER_PG to
 * `user:password@host:port/db`; without it these tests are skipped,
 * or fail when SQLCOMMENTER_REQUIRE_PG is set. Set
 * SQLCOMMENTER_LAZY_MODES to the lazy-loading modes the installed ORM must offer
 * (`generated`, `ghost`, `native`), so a dependency change can't drop one unnoticed.
 */
final class PostgresEndToEndTest extends TestCase
{
    use NeedsPostgres;
    use ReadsTags;

    private static ?Connection $connection = null;
    private static array $params = [];

    public static function setUpBeforeClass(): void
    {
        $target = getenv('SQLCOMMENTER_PG');
        if (!$target) {
            return;
        }
        $url = parse_url('pgsql://' . $target);
        self::$params = [
            'driver' => 'pdo_pgsql',
            'host' => $url['host'],
            'port' => $url['port'] ?? 5432,
            'dbname' => ltrim($url['path'], '/'),
            'user' => urldecode($url['user']),
            'password' => urldecode($url['pass'] ?? ''),
        ];
        self::$connection = self::connect(self::$params);
        $db = self::$connection;
        $db->executeStatement('DROP TABLE IF EXISTS sqlc_purchase, sqlc_customer');
        $db->executeStatement('CREATE TABLE sqlc_customer (id int PRIMARY KEY, name text NOT NULL)');
        $db->executeStatement('CREATE TABLE sqlc_purchase (id int PRIMARY KEY, customer_id int NOT NULL REFERENCES sqlc_customer)');
        $db->insert('sqlc_customer', ['id' => 1, 'name' => 'a']);
        $db->insert('sqlc_purchase', ['id' => 1, 'customer_id' => 1]);
    }

    protected function setUp(): void
    {
        if (self::$connection === null) {
            $this->skipWithoutPostgres();
        }
        // pg_stat_statements keeps one text per queryid, and comments don't change the
        // queryid, so without a reset an earlier test's text could stand in for this one's.
        self::$connection->executeQuery('SELECT pg_stat_statements_reset()');
    }

    private static function connect(array $params, array $innerMiddlewares = []): Connection
    {
        $config = new DbalConfiguration();
        // DBAL wraps the driver in list order, so a middleware listed first sees what ours sends.
        $config->setMiddlewares([...$innerMiddlewares, new Middleware()]);
        return DriverManager::getConnection($params, $config);
    }

    /** @return array{Connection, RecordingMiddleware} */
    private static function recordingConnection(): array
    {
        $recorder = new RecordingMiddleware();
        return [self::connect(self::$params, [$recorder]), $recorder];
    }

    private static function ormMajor(): int
    {
        return (int) InstalledVersions::getVersion('doctrine/orm');
    }

    /** The ways the installed ORM can build a lazy entity. */
    private static function lazyModes(): array
    {
        $modes = [];
        if (self::ormMajor() < 3) {
            $modes[] = 'generated';
        }
        if (trait_exists(LazyGhostTrait::class)) {
            $modes[] = 'ghost';
        }
        if (self::ormMajor() >= 3 && PHP_VERSION_ID >= 80400) {
            $modes[] = 'native';
        }
        return $modes;
    }

    public static function lazyModeProvider(): iterable
    {
        foreach (self::lazyModes() as $mode) {
            yield $mode => [$mode];
        }
    }

    private static function entityManager(string $lazyMode = '', ?Connection $connection = null, ?CacheItemPoolInterface $queryCache = null): EntityManager
    {
        $config = new Configuration();
        if ($queryCache !== null) {
            $config->setQueryCache($queryCache);
        }
        $config->setMetadataDriverImpl(new AttributeDriver([]));
        // A proxy class can be declared once per process, so each mode generates its own.
        $config->setProxyDir(sys_get_temp_dir() . '/sqlc-doctrine-proxies/' . ($lazyMode ?: 'default'));
        $config->setProxyNamespace('SqlcProxies\\' . ucfirst($lazyMode ?: 'default'));
        $config->setAutoGenerateProxyClasses(true);
        if ($lazyMode === 'ghost' && self::ormMajor() < 3) {
            $config->setLazyGhostObjectEnabled(true);
        }
        if (self::ormMajor() >= 3 && PHP_VERSION_ID >= 80400) {
            $config->enableNativeLazyObjects($lazyMode !== 'ghost');
        }
        return new EntityManager($connection ?? self::$connection, $config);
    }

    private static function recorded(string $like): string
    {
        $rows = self::$connection->fetchFirstColumn(
            "SELECT query FROM pg_stat_statements WHERE query LIKE ? AND query NOT LIKE '%pg_stat_statements%'",
            ['%' . $like . '%'],
        );
        self::assertCount(1, $rows, json_encode($rows));
        return $rows[0];
    }

    public function testTheExpectedLazyLoadingModesAreInstalled(): void
    {
        $expected = getenv('SQLCOMMENTER_LAZY_MODES');
        if (!$expected) {
            $this->markTestSkipped('SQLCOMMENTER_LAZY_MODES is not set');
        }
        $this->assertSame(explode(',', $expected), self::lazyModes());
    }

    public function testAQueryBuilderQueryTagsItsCallSite(): void
    {
        $line = __LINE__ + 1;
        self::$connection->createQueryBuilder()->select('id')->from('sqlc_customer')->where('name = :name')->setParameter('name', 'a')->executeQuery();

        $tags = self::readTags(self::recorded('FROM sqlc_customer WHERE name ='));
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testAQueryBuilderQueryTagsItsCallSite', $tags['func_name']);
        $this->assertSame('doctrine', $tags['db_driver']);
        // Without Symfony there is no request to name.
        $this->assertArrayNotHasKey('route', $tags);
        $this->assertArrayNotHasKey('method', $tags);
    }

    public function testADqlQueryTagsItsCallSite(): void
    {
        $em = self::entityManager();
        $line = __LINE__ + 1;
        $em->createQuery('SELECT c FROM ' . Customer::class . ' c WHERE c.id > 0 ORDER BY c.id')->getResult();

        $this->assertSame([__FILE__, $line], self::callSite(self::readTags(self::recorded('ORDER BY s0_.id'))['file']));
    }

    public function testARepositoryFindTagsItsCallSite(): void
    {
        $em = self::entityManager();
        $line = __LINE__ + 1;
        $em->getRepository(Customer::class)->findBy(['name' => 'a']);

        $this->assertSame([__FILE__, $line], self::callSite(self::readTags(self::recorded('WHERE t0.name ='))['file']));
    }

    public function testAFlushTagsTheLineThatFlushed(): void
    {
        $em = self::entityManager();
        $em->persist(new Customer(2, 'b'));
        try {
            $line = __LINE__ + 1;
            $em->flush();

            $this->assertSame([__FILE__, $line], self::callSite(self::readTags(self::recorded('INSERT INTO sqlc_customer'))['file']));
        } finally {
            self::$connection->delete('sqlc_customer', ['id' => 2]);
        }
    }

    public function testAQueryInATransactionalCallbackNamesTheMethodHoldingTheCallback(): void
    {
        $line = null;
        self::$connection->transactional(function (Connection $db) use (&$line): void {
            $this->assertSame(1, $db->getTransactionNestingLevel());
            $line = __LINE__ + 1;
            $db->fetchOne('SELECT 1 AS m_tx_callback');
        });

        $tags = self::readTags(self::recorded('m_tx_callback'));
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testAQueryInATransactionalCallbackNamesTheMethodHoldingTheCallback', $tags['func_name']);
    }

    public function testADqlQueryInWrapInTransactionNamesTheMethodHoldingTheCallback(): void
    {
        $line = null;
        self::entityManager()->wrapInTransaction(function (EntityManager $em) use (&$line): void {
            $this->assertSame(1, $em->getConnection()->getTransactionNestingLevel());
            $line = __LINE__ + 1;
            $em->createQuery('SELECT c.id FROM ' . Customer::class . ' c ORDER BY c.name DESC')->getResult();
        });

        $tags = self::readTags(self::recorded('ORDER BY s0_.name DESC'));
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testADqlQueryInWrapInTransactionNamesTheMethodHoldingTheCallback', $tags['func_name']);
    }

    public function testAWriteFlushedByWrapInTransactionTagsTheLineThatCalledIt(): void
    {
        try {
            // persist() only queues the entity. wrapInTransaction() flushes after the callback
            // returns, so the INSERT is sent from inside it, and its line is the app's.
            $line = __LINE__ + 1;
            self::entityManager()->wrapInTransaction(fn (EntityManager $em) => $em->persist(new Customer(4, 'm_tx_flush')));

            $tags = self::readTags(self::recorded('INSERT INTO sqlc_customer'));
            $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
            $this->assertSame('PostgresEndToEndTest.testAWriteFlushedByWrapInTransactionTagsTheLineThatCalledIt', $tags['func_name']);
        } finally {
            self::$connection->delete('sqlc_customer', ['id' => 4]);
        }
    }

    public function testAWriteFlushedBetweenBeginAndCommitTagsTheFlush(): void
    {
        $em = self::entityManager();
        $em->beginTransaction();
        try {
            $em->persist(new Customer(3, 'm_tx_begin'));
            $this->assertSame(1, $em->getConnection()->getTransactionNestingLevel());
            $line = __LINE__ + 1;
            $em->flush();
            $em->commit();

            $tags = self::readTags(self::recorded('INSERT INTO sqlc_customer'));
            $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
            $this->assertSame('PostgresEndToEndTest.testAWriteFlushedBetweenBeginAndCommitTagsTheFlush', $tags['func_name']);
        } finally {
            self::$connection->delete('sqlc_customer', ['id' => 3]);
        }
    }

    public function testAQueryInASavepointNamesTheMethodHoldingBothCallbacks(): void
    {
        if (!self::$connection->getNestTransactionsWithSavepoints()) {
            // DBAL 3 nests without savepoints unless asked; DBAL 4 always uses them.
            self::$connection->setNestTransactionsWithSavepoints(true);
        }
        $line = null;
        $savepointLine = null;
        self::$connection->transactional(function (Connection $db) use (&$line, &$savepointLine): void {
            $savepointLine = __LINE__ + 1;
            $db->transactional(function (Connection $db) use (&$line): void {
                $this->assertSame(2, $db->getTransactionNestingLevel());
                $line = __LINE__ + 1;
                $db->fetchOne('SELECT 1 AS m_savepoint');
            });
        });

        $tags = self::readTags(self::recorded('m_savepoint'));
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testAQueryInASavepointNamesTheMethodHoldingBothCallbacks', $tags['func_name']);
        // DBAL sends SAVEPOINT through the driver like any statement, so it names the line
        // that opened the inner transaction.
        $savepoints = self::$connection->fetchFirstColumn("SELECT query FROM pg_stat_statements WHERE query LIKE 'SAVEPOINT %'");
        $this->assertCount(1, $savepoints);
        $tags = self::readTags($savepoints[0]);
        $this->assertSame([__FILE__, $savepointLine], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testAQueryInASavepointNamesTheMethodHoldingBothCallbacks', $tags['func_name']);
    }

    #[DataProvider('lazyModeProvider')]
    public function testALazyLoadTagsTheLineThatTouchedTheAssociation(string $mode): void
    {
        $purchase = self::entityManager($mode)->find(Purchase::class, 1);
        $customer = $purchase->getCustomer();
        $this->assertLazyMode($mode, $customer);

        // getName() reads a property inside Customer; the tag names this line, not that one.
        $line = __LINE__ + 1;
        $this->assertSame('a', $customer->getName());

        $text = self::recorded('FROM sqlc_customer t0 WHERE t0.id =');
        fwrite(STDERR, "\nlazy load ({$mode}) stored: {$text}\n");
        $tags = self::readTags($text);
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testALazyLoadTagsTheLineThatTouchedTheAssociation', $tags['func_name']);
    }

    public function testALazyCollectionTagsTheLineThatTouchedIt(): void
    {
        $customer = self::entityManager()->find(Customer::class, 1);
        $line = __LINE__ + 1;
        $this->assertCount(1, $customer->getPurchases());

        $tags = self::readTags(self::recorded('FROM sqlc_purchase t0 WHERE t0.customer_id ='));
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testALazyCollectionTagsTheLineThatTouchedIt', $tags['func_name']);
    }

    // PHP runs one thread per request. Generators and fibers are where its code stops and
    // resumes, so they stand in for the awaits and threads of other runtimes.
    public function testAQueryAfterAGeneratorResumesNamesTheGenerator(): void
    {
        foreach (self::namesAfterAYield() as $_) {
        }

        $tags = self::readTags(self::recorded('m_generator'));
        $line = (new ReflectionMethod(self::class, 'namesAfterAYield'))->getStartLine() + 3;
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.namesAfterAYield', $tags['func_name']);
    }

    private static function namesAfterAYield(): Generator
    {
        yield 0;
        yield self::$connection->fetchFirstColumn('SELECT name AS m_generator FROM sqlc_customer');
    }

    public function testAQueryInAResumedFiberNamesTheMethodHoldingIt(): void
    {
        $line = null;
        $fiber = new Fiber(function () use (&$line): void {
            Fiber::suspend();
            $line = __LINE__ + 1;
            self::$connection->fetchOne('SELECT 1 AS m_fiber');
        });
        $fiber->start();
        $this->assertTrue($fiber->isSuspended());
        $fiber->resume();

        $tags = self::readTags(self::recorded('m_fiber'));
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testAQueryInAResumedFiberNamesTheMethodHoldingIt', $tags['func_name']);
    }

    public function testTheSameSqlFromTwoCallSitesSendsEachItsOwnTags(): void
    {
        [$db, $recorder] = self::recordingConnection();
        $first = __LINE__ + 1;
        $db->fetchOne('SELECT 1 AS m_two_sites');
        $second = __LINE__ + 1;
        $db->fetchOne('SELECT 1 AS m_two_sites');

        $this->assertCount(2, $recorder->sent);
        $this->assertSame([__FILE__, $first], self::callSite(self::readTags($recorder->sent[0])['file']));
        $this->assertSame([__FILE__, $second], self::callSite(self::readTags($recorder->sent[1])['file']));
        $this->assertSame('PostgresEndToEndTest.testTheSameSqlFromTwoCallSitesSendsEachItsOwnTags', self::readTags($recorder->sent[1])['func_name']);
        // pg_stat_statements keeps the first text it records for a statement (SPEC.md 3), so
        // the second call site's tags reach Postgres and are not stored.
        $this->assertSame([__FILE__, $first], self::callSite(self::readTags(self::recorded('m_two_sites'))['file']));
    }

    public function testTheQueryCacheDoesNotMixCallSites(): void
    {
        // The ORM caches the SQL a DQL string compiles to. The tags are added below it, in the
        // driver, so a cached compilation goes out with the tags of the line running it.
        [$db, $recorder] = self::recordingConnection();
        $cache = new ArrayAdapter();
        $em = self::entityManager('', $db, $cache);
        $dql = 'SELECT c.id FROM ' . Customer::class . ' c ORDER BY c.name ASC';
        $first = __LINE__ + 1;
        $em->createQuery($dql)->getResult();
        $second = __LINE__ + 1;
        $em->createQuery($dql)->getResult();

        $this->assertCount(1, $cache->getValues());
        $this->assertCount(2, $recorder->sent);
        $this->assertSame([__FILE__, $first], self::callSite(self::readTags($recorder->sent[0])['file']));
        $this->assertSame([__FILE__, $second], self::callSite(self::readTags($recorder->sent[1])['file']));
    }

    public function testAStatementPreparedOnceNamesTheLineThatPreparedIt(): void
    {
        // A limit, not a goal: the text, tags included, is fixed when the statement is
        // prepared, so every execution reports the prepare() line.
        [$db, $recorder] = self::recordingConnection();
        $prepared = __LINE__ + 1;
        $statement = $db->prepare('SELECT ? AS m_prepared');
        $statement->bindValue(1, 1);
        $statement->executeQuery();
        $statement->bindValue(1, 2);
        $statement->executeQuery();

        $this->assertCount(1, $recorder->sent);
        $this->assertSame([__FILE__, $prepared], self::callSite(self::readTags($recorder->sent[0])['file']));
        $this->assertSame([__FILE__, $prepared], self::callSite(self::readTags(self::recorded('m_prepared'))['file']));
    }

    public function testAPersistentConnectionReusedByTwoCallSitesTagsEach(): void
    {
        // A persistent PDO connection is PHP's pool: the next connection in the process with the
        // same credentials gets the same server session back.
        $first = self::connect(self::$params + ['persistent' => true]);
        $session = $first->fetchOne('SELECT pg_backend_pid()');
        $firstLine = __LINE__ + 1;
        $first->fetchOne('SELECT 1 AS m_persistent');
        $firstTags = self::readTags(self::recorded('m_persistent'));
        $first->close();
        self::$connection->executeQuery('SELECT pg_stat_statements_reset()');

        $second = self::connect(self::$params + ['persistent' => true]);
        $this->assertSame($session, $second->fetchOne('SELECT pg_backend_pid()'));
        $secondLine = __LINE__ + 1;
        $second->fetchOne('SELECT 1 AS m_persistent');
        $secondTags = self::readTags(self::recorded('m_persistent'));
        $second->close();

        $this->assertSame([__FILE__, $firstLine], self::callSite($firstTags['file']));
        $this->assertSame([__FILE__, $secondLine], self::callSite($secondTags['file']));
        $this->assertSame('PostgresEndToEndTest.testAPersistentConnectionReusedByTwoCallSitesTagsEach', $secondTags['func_name']);
    }

    public function testANativeQueryThroughTheOrmTagsItsCallSite(): void
    {
        $rsm = new ResultSetMapping();
        $rsm->addScalarResult('m_native', 'm_native');
        $line = __LINE__ + 1;
        $rows = self::entityManager()->createNativeQuery('SELECT name AS m_native FROM sqlc_customer WHERE id = ?', $rsm)->setParameter(1, 1)->getResult();

        $this->assertSame([['m_native' => 'a']], $rows);
        $this->assertSame([__FILE__, $line], self::callSite(self::readTags(self::recorded('m_native'))['file']));
    }

    public function testARawSelectWithAParameterTagsItsCallSite(): void
    {
        $line = __LINE__ + 1;
        $value = self::$connection->fetchOne('SELECT ? AS m_raw_select', [7]);

        // An untyped parameter reaches Postgres as text.
        $this->assertSame('7', $value);
        $this->assertSame([__FILE__, $line], self::callSite(self::readTags(self::recorded('m_raw_select'))['file']));
    }

    public function testARawSelectWithoutParametersTagsItsCallSite(): void
    {
        $line = __LINE__ + 1;
        self::$connection->executeQuery('SELECT 1 AS m_raw_query');

        $this->assertSame([__FILE__, $line], self::callSite(self::readTags(self::recorded('m_raw_query'))['file']));
    }

    public function testAStatementWithoutParametersTagsItsCallSite(): void
    {
        $line = __LINE__ + 1;
        self::$connection->executeStatement("UPDATE sqlc_customer SET name = 'a' WHERE id = 1");

        $this->assertSame([__FILE__, $line], self::callSite(self::readTags(self::recorded('UPDATE sqlc_customer SET name'))['file']));
    }

    public function testATrailingSemicolonStaysLast(): void
    {
        $line = __LINE__ + 1;
        self::$connection->executeQuery('SELECT 1 AS m_semicolon;');

        $text = self::recorded('m_semicolon');
        $this->assertStringContainsString('m_semicolon/*', $text);
        $tags = self::readTags($text);
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testATrailingSemicolonStaysLast', $tags['func_name']);
    }

    public function testAStatementThatAlreadyEndsInACommentIsSentUnchanged(): void
    {
        self::$connection->executeQuery("SELECT 1 AS m_own_comment /*mine='1'*/");

        $this->assertSame(['mine' => '1'], self::readTags(self::recorded('m_own_comment')));
    }

    public function testAStatementTheFrameworkSendsOnItsOwnNamesNoFile(): void
    {
        // Under PHPUnit a test method is always on the stack, so the framework's own statements
        // are sent from a separate process whose only file outside vendor/ is its entry script.
        exec(escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__DIR__ . '/Fixtures/public/index.php') . ' 2>&1', $output, $status);
        $this->assertSame(0, $status, implode("\n", $output));

        $sent = self::$connection->fetchFirstColumn(
            "SELECT query FROM pg_stat_statements WHERE query LIKE '%db_driver=''doctrine''%' AND query NOT LIKE '%pg_stat_statements%'",
        );
        $this->assertNotEmpty($sent);
        foreach ($sent as $text) {
            $this->assertSame(['db_driver' => 'doctrine'], self::readTags($text), $text);
        }
    }

    public function testAQuoteInTheCommentDoesNotUpsetPdoPlaceholders(): void
    {
        $comment = Comments::serialize(['file' => "/srv/it's/a b?.php:1"]);
        $row = self::$connection->fetchAssociative("SELECT ? AS v, ? AS w {$comment}", [5, 6]);

        $this->assertSame(['v' => '5', 'w' => '6'], $row);
    }

    private function assertLazyMode(string $mode, object $customer): void
    {
        $class = get_class($customer);
        match ($mode) {
            'generated' => $this->assertInstanceOf(\Doctrine\Common\Proxy\Proxy::class, $customer),
            'ghost' => $this->assertContains(LazyGhostTrait::class, class_uses($customer), $class),
            'native' => $this->assertTrue((new ReflectionClass($customer))->isUninitializedLazyObject($customer), $class),
        };
    }
}

#[ORM\Entity, ORM\Table(name: 'sqlc_customer')]
class Customer
{
    #[ORM\OneToMany(targetEntity: Purchase::class, mappedBy: 'customer')]
    private Collection $purchases;

    public function __construct(
        #[ORM\Id, ORM\Column]
        private int $id,
        #[ORM\Column]
        private string $name,
    ) {
        $this->purchases = new ArrayCollection();
    }

    public function getName(): string
    {
        return $this->name;
    }

    public function getPurchases(): Collection
    {
        return $this->purchases;
    }
}

#[ORM\Entity, ORM\Table(name: 'sqlc_purchase')]
class Purchase
{
    #[ORM\Id, ORM\Column]
    private int $id;

    #[ORM\ManyToOne(inversedBy: 'purchases')]
    #[ORM\JoinColumn(nullable: false)]
    private Customer $customer;

    public function getCustomer(): Customer
    {
        return $this->customer;
    }
}

/** Records every statement the driver is handed, after the tagging middleware wrapping it. */
final class RecordingMiddleware implements DriverMiddleware
{
    /** @var list<string> */
    public array $sent = [];

    public function wrap(DbalDriver $driver): DbalDriver
    {
        return new RecordingDriver($driver, $this);
    }
}

final class RecordingDriver extends AbstractDriverMiddleware
{
    public function __construct(DbalDriver $driver, private readonly RecordingMiddleware $recorder)
    {
        parent::__construct($driver);
    }

    public function connect(
        #[SensitiveParameter]
        array $params,
    ): DriverConnection {
        return new RecordingConnection(parent::connect($params), $this->recorder);
    }
}

final class RecordingConnection extends AbstractConnectionMiddleware
{
    public function __construct(DriverConnection $connection, private readonly RecordingMiddleware $recorder)
    {
        parent::__construct($connection);
    }

    public function prepare(string $sql): Statement
    {
        $this->recorder->sent[] = $sql;
        return parent::prepare($sql);
    }

    public function query(string $sql): Result
    {
        $this->recorder->sent[] = $sql;
        return parent::query($sql);
    }
}
