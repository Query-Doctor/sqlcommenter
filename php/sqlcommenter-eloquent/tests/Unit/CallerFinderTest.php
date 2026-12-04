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

    public function testAClosureHasNoFunctionName(): void
    {
        $frames = [
            self::frame('/srv/app/routes/web.php', 9, 'get', 'Illuminate\Database\Query\Builder'),
            self::frame('/srv/app/vendor/laravel/framework/src/Illuminate/Routing/Route.php', 238, '{closure}'),
        ];

        $this->assertEquals(
            new Caller('/srv/app/routes/web.php:9', null),
            CallerFinder::fromFrames($frames, self::OWN),
        );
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
