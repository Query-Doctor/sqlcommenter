<?php

namespace QueryDoctor\SqlCommenter\Doctrine\Tests\EndToEnd;

use Composer\InstalledVersions;
use Doctrine\Common\Collections\ArrayCollection;
use Doctrine\Common\Collections\Collection;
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
use QueryDoctor\SqlCommenter\Doctrine\Comments;
use QueryDoctor\SqlCommenter\Doctrine\Middleware;
use ReflectionClass;
use Symfony\Component\VarExporter\LazyGhostTrait;

/**
 * End to end: the comment reaches Postgres and Query Doctor reads the call site from it.
 *
 * Needs a Postgres with pg_stat_statements loaded. Set SQLCOMMENTER_PG to
 * `user:password@host:port/db`; without it these tests are skipped. Set
 * SQLCOMMENTER_LAZY_MODES to the lazy-loading modes the installed ORM must offer
 * (`generated`, `ghost`, `native`), so a dependency change can't drop one unnoticed.
 */
final class PostgresEndToEndTest extends TestCase
{
    private static ?Connection $connection = null;

    public static function setUpBeforeClass(): void
    {
        $target = getenv('SQLCOMMENTER_PG');
        if (!$target) {
            return;
        }
        $url = parse_url('pgsql://' . $target);
        $config = new DbalConfiguration();
        $config->setMiddlewares([new Middleware()]);
        self::$connection = DriverManager::getConnection([
            'driver' => 'pdo_pgsql',
            'host' => $url['host'],
            'port' => $url['port'] ?? 5432,
            'dbname' => ltrim($url['path'], '/'),
            'user' => urldecode($url['user']),
            'password' => urldecode($url['pass'] ?? ''),
        ], $config);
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
            $this->markTestSkipped('SQLCOMMENTER_PG is not set');
        }
        // pg_stat_statements keeps one text per queryid, and comments don't change the
        // queryid, so without a reset an earlier test's text could stand in for this one's.
        self::$connection->executeQuery('SELECT pg_stat_statements_reset()');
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

    private static function entityManager(string $lazyMode = ''): EntityManager
    {
        $config = new Configuration();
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
        return new EntityManager(self::$connection, $config);
    }

    /** Query Doctor's reading of a trailing SQLCommenter comment (core/src/sql/analyzer.ts). */
    private static function readTags(string $queryText): array
    {
        $end = rtrim(rtrim(rtrim($queryText), ';'));
        self::assertStringEndsWith('*/', $end, $queryText);
        $body = trim(substr($end, strrpos($end, '/*') + 2, -2));
        $tags = [];
        foreach (explode(',', $body) as $pair) {
            [$key, $value] = explode('=', $pair);
            $tags[rawurldecode(str_replace("\\'", "'", $key))] =
                rawurldecode(str_replace("\\'", "'", trim($value, "'")));
        }
        return $tags;
    }

    /** Query Doctor's `callerPath`, plus the line it strips off. */
    private static function callSite(string $fileTag): array
    {
        $first = trim(explode(';', $fileTag)[0]);
        preg_match('/:(\d+)(?::\d+)?$/', $first, $match, PREG_OFFSET_CAPTURE);
        return [substr($first, 0, $match[0][1]), (int) $match[1][0]];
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
        $this->assertSame([__FILE__, $line], self::callSite(self::readTags($text)['file']));
    }

    public function testALazyCollectionTagsTheLineThatTouchedIt(): void
    {
        $customer = self::entityManager()->find(Customer::class, 1);
        $line = __LINE__ + 1;
        $this->assertCount(1, $customer->getPurchases());

        $this->assertSame([__FILE__, $line], self::callSite(self::readTags(self::recorded('FROM sqlc_purchase t0 WHERE t0.customer_id ='))['file']));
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
        self::$connection->executeQuery('SELECT 1 AS m_semicolon;');

        $text = self::recorded('m_semicolon');
        $this->assertStringContainsString('m_semicolon/*', $text);
        $this->assertArrayHasKey('file', self::readTags($text));
    }

    public function testAStatementThatAlreadyEndsInACommentIsSentUnchanged(): void
    {
        self::$connection->executeQuery("SELECT 1 AS m_own_comment /*mine='1'*/");

        $this->assertSame(['mine' => '1'], self::readTags(self::recorded('m_own_comment')));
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
