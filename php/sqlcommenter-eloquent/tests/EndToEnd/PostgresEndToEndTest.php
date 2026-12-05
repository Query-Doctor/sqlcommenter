<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Tests\EndToEnd;

use Fiber;
use Generator;
use Illuminate\Database\Capsule\Manager as Capsule;
use Illuminate\Database\Connection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use PHPUnit\Framework\TestCase;
use QueryDoctor\SqlCommenter\Eloquent\Comments;
use PDO;
use PDOStatement;
use QueryDoctor\SqlCommenter\Eloquent\SqlCommenter;
use ReflectionMethod;

/**
 * End to end: the comment reaches Postgres and Query Doctor reads the call site from it.
 *
 * Needs a Postgres with pg_stat_statements loaded. Set SQLCOMMENTER_PG to
 * `user:password@host:port/db`; without it these tests are skipped,
 * or fail when SQLCOMMENTER_REQUIRE_PG is set.
 */
final class PostgresEndToEndTest extends TestCase
{
    use NeedsPostgres;
    use ReadsTags;

    private static ?Capsule $capsule = null;
    private static array $config = [];

    public static function setUpBeforeClass(): void
    {
        $target = getenv('SQLCOMMENTER_PG');
        if (!$target) {
            return;
        }
        $url = parse_url('pgsql://' . $target);
        SqlCommenter::register();
        self::$config = [
            'driver' => 'pgsql',
            'host' => $url['host'],
            'port' => $url['port'] ?? 5432,
            'database' => ltrim($url['path'], '/'),
            'username' => urldecode($url['user']),
            'password' => urldecode($url['pass'] ?? ''),
        ];
        self::$capsule = new Capsule();
        self::$capsule->addConnection(self::$config);
        self::$capsule->setAsGlobal();
        self::$capsule->bootEloquent();
        $db = self::$capsule->getConnection();
        $db->statement('DROP TABLE IF EXISTS sqlc_purchase, sqlc_customer');
        $db->statement('CREATE TABLE sqlc_customer (id int PRIMARY KEY, name text NOT NULL)');
        $db->statement('CREATE TABLE sqlc_purchase (id int PRIMARY KEY, customer_id int NOT NULL REFERENCES sqlc_customer)');
        $db->table('sqlc_customer')->insert(['id' => 1, 'name' => 'a']);
        $db->table('sqlc_purchase')->insert(['id' => 1, 'customer_id' => 1]);
    }

    protected function setUp(): void
    {
        if (self::$capsule === null) {
            $this->skipWithoutPostgres();
        }
        // pg_stat_statements keeps one text per queryid, and comments don't change the
        // queryid, so without a reset an earlier test's text could stand in for this one's.
        self::$capsule->getConnection()->select('SELECT pg_stat_statements_reset()');
    }

    private static function recorded(string $like): string
    {
        $rows = self::$capsule->getConnection()->select(
            "SELECT query FROM pg_stat_statements WHERE query LIKE ? AND query NOT LIKE '%pg_stat_statements%'",
            ['%' . $like . '%'],
        );
        self::assertCount(1, $rows, json_encode($rows));
        return $rows[0]->query;
    }

    /** A connection whose PDO records every statement it is handed, as the driver gets it. */
    private static function recordingConnection(): Connection
    {
        self::$capsule->addConnection(self::$config, 'recording');
        $connection = self::$capsule->getDatabaseManager()->connection('recording');
        $connection->setPdo(new RecordingPdo(
            sprintf('pgsql:host=%s;port=%d;dbname=%s', self::$config['host'], self::$config['port'], self::$config['database']),
            self::$config['username'],
            self::$config['password'],
        ));
        return $connection;
    }

    public function testAQueryBuilderQueryTagsItsCallSite(): void
    {
        $line = __LINE__ + 1;
        Capsule::table('sqlc_customer')->where('name', 'a')->get();

        $tags = self::readTags(self::recorded('from "sqlc_customer" where "name"'));
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testAQueryBuilderQueryTagsItsCallSite', $tags['func_name']);
        $this->assertSame('eloquent', $tags['db_driver']);
        // Without a Laravel app there is no request to name.
        $this->assertArrayNotHasKey('route', $tags);
        $this->assertArrayNotHasKey('method', $tags);
    }

    public function testAModelQueryTagsItsCallSite(): void
    {
        $line = __LINE__ + 1;
        Customer::query()->where('id', '>', 0)->orderBy('id')->first();

        $tags = self::readTags(self::recorded('order by "id"'));
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
    }

    public function testALazyLoadTagsTheLineThatTouchedTheRelation(): void
    {
        $purchase = Purchase::query()->findOrFail(1);
        $line = __LINE__ + 1;
        $this->assertSame('a', $purchase->customer->name);

        $text = self::recorded('from "sqlc_customer" where "sqlc_customer"."id"');
        fwrite(STDERR, "\nlazy load stored: {$text}\n");
        $tags = self::readTags($text);
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testALazyLoadTagsTheLineThatTouchedTheRelation', $tags['func_name']);
    }

    public function testALazyLoadInALoopTagsTheLineInTheLoop(): void
    {
        $line = null;
        foreach (Purchase::query()->get() as $purchase) {
            $line = __LINE__ + 1;
            $this->assertSame('a', $purchase->customer->name);
        }

        $tags = self::readTags(self::recorded('from "sqlc_customer" where "sqlc_customer"."id"'));
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testALazyLoadInALoopTagsTheLineInTheLoop', $tags['func_name']);
    }

    // PHP runs one thread per request. Generators and fibers are where its code stops and
    // resumes, so they stand in for the awaits and threads of other runtimes.
    public function testAQueryAfterAGeneratorResumesNamesTheGenerator(): void
    {
        foreach (self::customerIdsAfterAYield() as $_) {
        }

        $tags = self::readTags(self::recorded('m_generator'));
        $line = (new ReflectionMethod(self::class, 'customerIdsAfterAYield'))->getStartLine() + 3;
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.customerIdsAfterAYield', $tags['func_name']);
    }

    private static function customerIdsAfterAYield(): Generator
    {
        yield 0;
        yield Capsule::table('sqlc_customer')->select('id as m_generator')->get();
    }

    public function testACursorTagsTheLineThatStartedIterating(): void
    {
        // cursor() sends its query from inside a generator, when the loop first asks for a row.
        $line = __LINE__ + 1;
        foreach (Customer::query()->select('id as m_cursor')->cursor() as $_) {
        }

        $tags = self::readTags(self::recorded('m_cursor'));
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testACursorTagsTheLineThatStartedIterating', $tags['func_name']);
    }

    public function testAQueryInAResumedFiberNamesTheMethodHoldingIt(): void
    {
        $line = null;
        $fiber = new Fiber(function () use (&$line): void {
            Fiber::suspend();
            $line = __LINE__ + 1;
            Capsule::table('sqlc_customer')->select('id as m_fiber')->get();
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
        $db = self::recordingConnection();
        $first = __LINE__ + 1;
        $db->table('sqlc_customer')->select('id as m_two_sites')->get();
        $second = __LINE__ + 1;
        $db->table('sqlc_customer')->select('id as m_two_sites')->get();

        $sent = $db->getPdo()->sent;
        $this->assertCount(2, $sent);
        $this->assertSame([__FILE__, $first], self::callSite(self::readTags($sent[0])['file']));
        $this->assertSame([__FILE__, $second], self::callSite(self::readTags($sent[1])['file']));
        $this->assertSame('PostgresEndToEndTest.testTheSameSqlFromTwoCallSitesSendsEachItsOwnTags', self::readTags($sent[1])['func_name']);
        // pg_stat_statements keeps the first text it records for a statement (SPEC.md 3), so
        // the second call site's tags reach Postgres and are not stored.
        $this->assertSame([__FILE__, $first], self::callSite(self::readTags(self::recorded('m_two_sites'))['file']));
    }

    // Laravel keeps no statement cache: every query calls PDO::prepare() with its own tagged
    // text, as the test above records, and PDO caches no statements.

    public function testAPersistentConnectionReusedByTwoCallSitesTagsEach(): void
    {
        // A persistent PDO connection is PHP's pool: the next connection in the process with the
        // same credentials gets the same server session back.
        self::$capsule->addConnection(self::$config + ['options' => [PDO::ATTR_PERSISTENT => true]], 'persistent');
        $manager = self::$capsule->getDatabaseManager();
        try {
            $first = Capsule::connection('persistent');
            $session = $first->selectOne('SELECT pg_backend_pid() AS pid')->pid;
            $firstLine = __LINE__ + 1;
            $first->table('sqlc_customer')->select('id as m_persistent')->get();
            $firstTags = self::readTags(self::recorded('m_persistent'));
            self::$capsule->getConnection()->select('SELECT pg_stat_statements_reset()');

            $manager->purge('persistent');
            $second = Capsule::connection('persistent');
            $this->assertNotSame($first, $second);
            $this->assertSame($session, $second->selectOne('SELECT pg_backend_pid() AS pid')->pid);
            $secondLine = __LINE__ + 1;
            $second->table('sqlc_customer')->select('id as m_persistent')->get();
            $secondTags = self::readTags(self::recorded('m_persistent'));
        } finally {
            $manager->purge('persistent');
        }

        $this->assertSame([__FILE__, $firstLine], self::callSite($firstTags['file']));
        $this->assertSame([__FILE__, $secondLine], self::callSite($secondTags['file']));
        $this->assertSame('PostgresEndToEndTest.testAPersistentConnectionReusedByTwoCallSitesTagsEach', $secondTags['func_name']);
    }

    public function testAQueryInATransactionCallbackNamesTheMethodHoldingTheCallback(): void
    {
        $db = Capsule::connection();
        $line = null;
        $db->transaction(function () use ($db, &$line): void {
            $this->assertSame(1, $db->transactionLevel());
            $line = __LINE__ + 1;
            $db->table('sqlc_customer')->select('id as m_tx_callback')->get();
        });

        $tags = self::readTags(self::recorded('m_tx_callback'));
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testAQueryInATransactionCallbackNamesTheMethodHoldingTheCallback', $tags['func_name']);
    }

    public function testAQueryInAnArrowFunctionTransactionNamesTheMethodHoldingIt(): void
    {
        $db = Capsule::connection();
        $line = __LINE__ + 1;
        $db->transaction(fn () => $db->table('sqlc_customer')->select('id as m_tx_arrow')->get());

        $tags = self::readTags(self::recorded('m_tx_arrow'));
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testAQueryInAnArrowFunctionTransactionNamesTheMethodHoldingIt', $tags['func_name']);
    }

    public function testAWriteBetweenBeginAndCommitTagsItsCallSite(): void
    {
        $db = Capsule::connection();
        $db->beginTransaction();
        try {
            $line = __LINE__ + 1;
            Customer::query()->create(['id' => 3, 'name' => 'm_tx_begin']);
            $this->assertSame(1, $db->transactionLevel());
            $db->commit();

            $tags = self::readTags(self::recorded('insert into "sqlc_customer"'));
            $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
            $this->assertSame('PostgresEndToEndTest.testAWriteBetweenBeginAndCommitTagsItsCallSite', $tags['func_name']);
        } finally {
            $db->table('sqlc_customer')->where('id', 3)->delete();
        }
    }

    public function testAQueryInASavepointNamesTheMethodHoldingBothCallbacks(): void
    {
        $db = Capsule::connection();
        $line = null;
        $db->transaction(function () use ($db, &$line): void {
            $db->transaction(function () use ($db, &$line): void {
                $this->assertSame(2, $db->transactionLevel());
                $line = __LINE__ + 1;
                $db->table('sqlc_customer')->select('id as m_savepoint')->get();
            });
        });

        // The inner callback ran in a savepoint. Laravel sends SAVEPOINT straight to PDO, so
        // that statement itself carries no tags.
        $this->assertSame('SAVEPOINT $1', self::recorded('SAVEPOINT'));
        $tags = self::readTags(self::recorded('m_savepoint'));
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testAQueryInASavepointNamesTheMethodHoldingBothCallbacks', $tags['func_name']);
    }

    public function testARawSelectWithABindingTagsItsCallSite(): void
    {
        $line = __LINE__ + 1;
        $rows = Capsule::select('SELECT ? AS m_raw_select', [7]);

        // An untyped parameter reaches Postgres as text.
        $this->assertSame('7', $rows[0]->m_raw_select);
        $this->assertSame([__FILE__, $line], self::callSite(self::readTags(self::recorded('m_raw_select'))['file']));
    }

    public function testATrailingSemicolonStaysLast(): void
    {
        $line = __LINE__ + 1;
        Capsule::select('SELECT 1 AS m_semicolon;');

        $text = self::recorded('m_semicolon');
        $this->assertStringContainsString('m_semicolon/*', $text);
        $tags = self::readTags($text);
        $this->assertSame([__FILE__, $line], self::callSite($tags['file']));
        $this->assertSame('PostgresEndToEndTest.testATrailingSemicolonStaysLast', $tags['func_name']);
    }

    public function testAStatementThatAlreadyEndsInACommentIsSentUnchanged(): void
    {
        Capsule::select("SELECT 1 AS m_own_comment /*mine='1'*/");

        $this->assertSame(['mine' => '1'], self::readTags(self::recorded('m_own_comment')));
    }

    public function testAStatementTheFrameworkSendsOnItsOwnNamesNoFile(): void
    {
        // Under PHPUnit a test method is always on the stack, so the framework's own statement
        // is sent from a separate process whose only file outside vendor/ is its entry script.
        exec(escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__DIR__ . '/Fixtures/public/index.php') . ' 2>&1', $output, $status);
        $this->assertSame(0, $status, implode("\n", $output));

        $this->assertSame(['db_driver' => 'eloquent'], self::readTags(self::recorded('from pg_class c, pg_namespace n')));
    }

    public function testTheQueryLogKeepsTheStatementAsWritten(): void
    {
        $connection = Capsule::connection();
        $connection->flushQueryLog();
        $connection->enableQueryLog();
        try {
            Capsule::select('SELECT 1 AS m_query_log');
        } finally {
            $connection->disableQueryLog();
        }

        $this->assertSame('SELECT 1 AS m_query_log', $connection->getQueryLog()[0]['query']);
        $this->assertArrayHasKey('file', self::readTags(self::recorded('m_query_log')));
    }

    public function testAQuoteInTheCommentDoesNotUpsetPdoPlaceholders(): void
    {
        $comment = Comments::serialize(['file' => "/srv/it's/a b?.php:1"]);
        $statement = Capsule::connection()->getPdo()->prepare("SELECT ? AS v, ? AS w {$comment}");
        $statement->execute([5, 6]);

        $this->assertSame(['v' => '5', 'w' => '6'], $statement->fetch(\PDO::FETCH_ASSOC));
    }
}

final class Customer extends Model
{
    protected $table = 'sqlc_customer';
    public $timestamps = false;
    protected $guarded = [];
}

final class Purchase extends Model
{
    protected $table = 'sqlc_purchase';
    public $timestamps = false;

    public function customer(): BelongsTo
    {
        return $this->belongsTo(Customer::class);
    }
}

final class RecordingPdo extends PDO
{
    /** @var list<string> */
    public array $sent = [];

    public function prepare(string $query, array $options = []): PDOStatement|false
    {
        $this->sent[] = $query;
        return parent::prepare($query, $options);
    }

    public function exec(string $statement): int|false
    {
        $this->sent[] = $statement;
        return parent::exec($statement);
    }
}
