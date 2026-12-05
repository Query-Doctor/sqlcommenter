<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Tests\Unit;

use PHPUnit\Framework\TestCase;
use QueryDoctor\SqlCommenter\Eloquent\Caller;
use QueryDoctor\SqlCommenter\Eloquent\CallerFinder;

final class CallerFinderTest extends TestCase
{
    private const OWN = '/pkg/src/';

    private static function frame(?string $file, ?int $line, string $function, ?string $class = null): array
    {
        $frame = ['function' => $function];
        if ($file !== null) {
            $frame['file'] = $file;
            $frame['line'] = $line;
        }
        if ($class !== null) {
            $frame['class'] = $class;
            $frame['type'] = '->';
        }
        return $frame;
    }

    public function testTheFirstFrameOutsideVendorAndThisPackageIsTheCaller(): void
    {
        $frames = [
            self::frame('/pkg/src/TagsStatements.php', 30, 'find', CallerFinder::class),
            self::frame('/srv/app/vendor/illuminate/database/Connection.php', 433, 'runQueryCallback'),
            self::frame('/srv/app/vendor/illuminate/database/Query/Builder.php', 3100, 'select'),
            self::frame('/srv/app/app/Http/Controllers/OrderController.php', 42, 'get', 'Illuminate\Database\Eloquent\Builder'),
            self::frame('/srv/app/vendor/laravel/framework/src/Illuminate/Routing/Controller.php', 54, 'index', 'App\Http\Controllers\OrderController'),
        ];

        $this->assertEquals(
            new Caller('/srv/app/app/Http/Controllers/OrderController.php:42', 'OrderController.index'),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testAFrameWithNoFileIsSkipped(): void
    {
        $frames = [
            self::frame(null, null, 'call_user_func'),
            self::frame('/srv/app/app/Models/Order.php', 12, 'first', 'Illuminate\Database\Eloquent\Builder'),
            self::frame('/srv/app/app/Models/Order.php', 30, 'latest', 'App\Models\Order'),
        ];

        $this->assertEquals(
            new Caller('/srv/app/app/Models/Order.php:12', 'Order.latest'),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testCodeAtTheTopOfAScriptHasNoFunctionName(): void
    {
        $frames = [self::frame('/srv/app/scripts/backfill.php', 7, 'select', 'Illuminate\Database\Connection')];

        $this->assertEquals(
            new Caller('/srv/app/scripts/backfill.php:7', null),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testAClosureOutsideAnyFunctionHasNoFunctionName(): void
    {
        // A route closure in `routes/web.php`, before PHP 8.4 and since.
        foreach (['{closure}', '{closure:/srv/app/routes/web.php:8}'] as $closure) {
            $frames = [
                self::frame('/srv/app/routes/web.php', 9, 'get', 'Illuminate\Database\Query\Builder'),
                self::frame('/srv/app/vendor/laravel/framework/src/Illuminate/Routing/Route.php', 238, $closure),
            ];

            $this->assertEquals(
                new Caller('/srv/app/routes/web.php:9', null),
                CallerFinder::fromFrames($frames, self::OWN),
                $closure,
            );
        }
    }

    public function testAClosureIsNamedAfterTheFunctionItsNameGivesSincePhp84(): void
    {
        $cases = [
            '{closure:App\Jobs\Report::handle():11}' => 'Report.handle',
            '{closure:{closure:App\Jobs\Report::handle():11}:12}' => 'Report.handle',
            '{closure:App\helper():11}' => 'App\helper',
            '{closure:{closure:/srv/app/routes/web.php:8}:9}' => null,
        ];
        foreach ($cases as $closure => $expected) {
            $frames = [
                self::frame('/srv/app/app/Jobs/Report.php', 13, 'get', 'Illuminate\Database\Query\Builder'),
                self::frame('/srv/app/vendor/laravel/framework/src/Illuminate/Database/Concerns/ManagesTransactions.php', 35, $closure, 'App\Jobs\Report'),
            ];

            $this->assertEquals(
                new Caller('/srv/app/app/Jobs/Report.php:13', $expected),
                CallerFinder::fromFrames($frames, self::OWN),
                $closure,
            );
        }
    }

    public function testAClosureCalledByItsHolderIsNamedAfterIt(): void
    {
        [$frames, $line] = (new ClosureHolder())->callsAnArrowFunction();

        $this->assertEquals(new Caller(__FILE__ . ':' . $line, 'ClosureHolder.callsAnArrowFunction'), CallerFinder::fromFrames($frames, self::OWN));
    }

    public function testANestedClosureIsNamedAfterTheFunctionHoldingBoth(): void
    {
        [$frames, $line] = ClosureHolder::nestsClosures();

        $this->assertEquals(new Caller(__FILE__ . ':' . $line, 'ClosureHolder.nestsClosures'), CallerFinder::fromFrames($frames, self::OWN));
    }

    public function testAClosureInATraitMethodIsNamedAfterTheClassUsingTheTrait(): void
    {
        [$frames, $line] = (new ClosureHolder())->callsFromATrait();

        $this->assertEquals(new Caller(__FILE__ . ':' . $line, 'ClosureHolder.callsFromATrait'), CallerFinder::fromFrames($frames, self::OWN));
    }

    public function testAClosureCalledAfterItsHolderReturnedIsNamedAfterIt(): void
    {
        // A model event registered in `booted()` runs long after `booted()` returned.
        $holder = new ClosureHolder();
        $holder->registers();
        [$frames, $line] = $holder->fire();

        $this->assertEquals(new Caller(__FILE__ . ':' . $line, 'ClosureHolder.registers'), CallerFinder::fromFrames($frames, self::OWN));
    }

    public function testAClosureInAFunctionIsNamedAfterTheFunction(): void
    {
        [$frames, $line] = closure_holder();

        $this->assertEquals(new Caller(__FILE__ . ':' . $line, __NAMESPACE__ . '\closure_holder'), CallerFinder::fromFrames($frames, self::OWN));
    }

    public function testAPlainFunctionIsNamedWithoutAClass(): void
    {
        $frames = [
            self::frame('/srv/app/app/helpers.php', 5, 'select', 'Illuminate\Database\Connection'),
            self::frame('/srv/app/app/Jobs/Report.php', 20, 'load_orders'),
        ];

        $this->assertEquals(
            new Caller('/srv/app/app/helpers.php:5', 'load_orders'),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testEvaluatedCodeIsNotAFile(): void
    {
        $frames = [
            self::frame("/srv/app/vendor/psy/psysh/src/ExecutionLoopClosure.php(53) : eval()'d code", 1, 'get'),
        ];

        $this->assertNull(CallerFinder::fromFrames($frames, self::OWN));
    }

    public function testNoAppFrameIsNoCaller(): void
    {
        $frames = [
            self::frame('/pkg/src/TagsStatements.php', 30, 'find', CallerFinder::class),
            self::frame('/srv/app/vendor/illuminate/database/Connection.php', 433, 'runQueryCallback'),
        ];

        $this->assertNull(CallerFinder::fromFrames($frames, self::OWN));
    }

    public function testAWindowsVendorDirectoryIsSkipped(): void
    {
        $frames = [
            self::frame('C:\\app\\vendor\\illuminate\\database\\Connection.php', 433, 'runQueryCallback'),
            self::frame('C:\\app\\app\\Models\\Order.php', 12, 'first'),
        ];

        $this->assertEquals(
            new Caller('C:\\app\\app\\Models\\Order.php:12', null),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testLaravelsEntryScriptsAreNotTheCaller(): void
    {
        // A query the framework issues itself (session, auth, cache) has no app frame
        // but the entry script that booted the request or command.
        foreach (['/srv/app/public/index.php', '/srv/app/artisan'] as $entry) {
            $frames = [
                self::frame('/srv/app/vendor/laravel/framework/src/Illuminate/Session/DatabaseSessionHandler.php', 96, 'first', 'Illuminate\Database\Query\Builder'),
                self::frame('/srv/app/vendor/laravel/framework/src/Illuminate/Foundation/Http/Kernel.php', 145, 'read', 'Illuminate\Session\DatabaseSessionHandler'),
                self::frame($entry, 17, 'handleRequest', 'Illuminate\Foundation\Application'),
            ];

            $this->assertNull(CallerFinder::fromFrames($frames, self::OWN), $entry);
        }
    }
}

trait HoldsAClosure
{
    public function callsFromATrait(): array
    {
        return ClosureHolder::run(fn () => [ClosureHolder::frames(), __LINE__]);
    }
}

/** Closures written in methods and a function, each returning the frames its body sees. */
final class ClosureHolder
{
    use HoldsAClosure;

    private ?\Closure $listener = null;

    public static function frames(): array
    {
        return debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS);
    }

    /** Stands in for `DB::transaction()`: calls the closure it is given. */
    public static function run(callable $callback): array
    {
        return $callback();
    }

    public function callsAnArrowFunction(): array
    {
        return self::run(fn () => [self::frames(), __LINE__]);
    }

    public static function nestsClosures(): array
    {
        return self::run(function () {
            return self::run(fn () => [self::frames(), __LINE__]);
        });
    }

    public function registers(): void
    {
        $this->listener = fn () => [self::frames(), __LINE__];
    }

    public function fire(): array
    {
        return ($this->listener)();
    }
}

function closure_holder(): array
{
    return ClosureHolder::run(fn () => [ClosureHolder::frames(), __LINE__]);
}
