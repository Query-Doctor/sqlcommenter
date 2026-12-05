<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Tests\EndToEnd;

use Fiber;
use Generator;
use Illuminate\Database\Capsule\Manager as Capsule;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use PHPUnit\Framework\TestCase;
use QueryDoctor\SqlCommenter\Eloquent\Comments;
use QueryDoctor\SqlCommenter\Eloquent\SqlCommenter;
use ReflectionMethod;

/**
 * End to end: the comment reaches Postgres and Query Doctor reads the call site from it.
 *
 * Needs a Postgres with pg_stat_statements loaded. Set SQLCOMMENTER_PG to
 * `user:password@host:port/db`; without it these tests are skipped.
 */
final class PostgresEndToEndTest extends TestCase
{
    use ReadsTags;

    private static ?Capsule $capsule = null;

    public static function setUpBeforeClass(): void
    {
        $target = getenv('SQLCOMMENTER_PG');
        if (!$target) {
            return;
        }
        $url = parse_url('pgsql://' . $target);
        SqlCommenter::register();
        self::$capsule = new Capsule();
        self::$capsule->addConnection([
            'driver' => 'pgsql',
            'host' => $url['host'],
            'port' => $url['port'] ?? 5432,
            'database' => ltrim($url['path'], '/'),
            'username' => urldecode($url['user']),
            'password' => urldecode($url['pass'] ?? ''),
        ]);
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
            $this->markTestSkipped('SQLCOMMENTER_PG is not set');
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
        Capsule::select('SELECT 1 AS m_semicolon;');

        $text = self::recorded('m_semicolon');
        $this->assertStringContainsString('m_semicolon/*', $text);
        $this->assertArrayHasKey('file', self::readTags($text));
    }

    public function testAStatementThatAlreadyEndsInACommentIsSentUnchanged(): void
    {
        Capsule::select("SELECT 1 AS m_own_comment /*mine='1'*/");

        $this->assertSame(['mine' => '1'], self::readTags(self::recorded('m_own_comment')));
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
