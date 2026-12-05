<?php

namespace QueryDoctor\SqlCommenter\Doctrine\Tests\Unit;

use PHPUnit\Framework\TestCase;
use QueryDoctor\SqlCommenter\Doctrine\Caller;
use QueryDoctor\SqlCommenter\Doctrine\CallerFinder;

final class CallerFinderTest extends TestCase
{
    private const OWN = '/pkg/src/';

    private const DBAL = '/srv/app/vendor/doctrine/dbal/src/Connection.php';
    private const PERSISTER = '/srv/app/vendor/doctrine/orm/src/Persisters/Entity/BasicEntityPersister.php';
    private const ENTITY = '/srv/app/src/Entity/Customer.php';
    private const CONTROLLER = '/srv/app/src/Controller/OrderController.php';

    private static function frame(?string $file, ?int $line, string $function, ?string $class = null, ?object $object = null, ?array $args = null): array
    {
        $frame = ['function' => $function];
        if ($file !== null) {
            $frame['file'] = $file;
            $frame['line'] = $line;
        }
        if ($class !== null) {
            $frame['class'] = $class;
            $frame['type'] = $object === null ? '::' : '->';
        }
        if ($object !== null) {
            $frame['object'] = $object;
        }
        if ($args !== null) {
            $frame['args'] = $args;
        }
        return $frame;
    }

    /** The frames from this package down to the ORM loading an entity, innermost first. */
    private static function loadFrames(): array
    {
        return [
            self::frame('/pkg/src/SqlCommenter.php', 30, 'find', CallerFinder::class),
            self::frame('/pkg/src/TagsStatements.php', 14, 'tag', 'QueryDoctor\SqlCommenter\Doctrine\SqlCommenter'),
            self::frame(self::DBAL, 797, 'prepare', 'QueryDoctor\SqlCommenter\Doctrine\Dbal4Connection'),
            self::frame(self::PERSISTER, 751, 'executeQuery', 'Doctrine\DBAL\Connection'),
            self::frame('/srv/app/vendor/doctrine/orm/src/Proxy/ProxyFactory.php', 265, 'loadById', 'Doctrine\ORM\Persisters\Entity\BasicEntityPersister'),
        ];
    }

    /** ORM 3 on PHP 8.4: the engine calls Doctrine's initializer where the entity's code first reads a property. */
    private static function nativeTrigger(int $line, object $entity): array
    {
        return self::frame(self::ENTITY, $line, '{closure:Doctrine\ORM\Proxy\ProxyFactory::getProxy():259}', 'Doctrine\ORM\Proxy\ProxyFactory', null, [$entity]);
    }

    /** ORM 3 before PHP 8.4, and ORM 2 with lazy ghosts on: the proxy's `__get` initializes it. */
    private static function ghostTrigger(int $line, object $proxy): array
    {
        return self::frame(self::ENTITY, $line, '__get', 'DoctrineProxies\__CG__\App\Entity\Customer', $proxy);
    }

    public function testTheFirstFrameOutsideVendorAndThisPackageIsTheCaller(): void
    {
        $frames = [
            self::frame('/pkg/src/SqlCommenter.php', 30, 'find', CallerFinder::class),
            self::frame(self::DBAL, 797, 'prepare', 'QueryDoctor\SqlCommenter\Doctrine\Dbal4Connection'),
            self::frame('/srv/app/vendor/doctrine/orm/src/EntityRepository.php', 100, 'executeQuery', 'Doctrine\DBAL\Connection'),
            self::frame(self::CONTROLLER, 42, 'findBy', 'Doctrine\ORM\EntityRepository'),
            self::frame('/srv/app/vendor/symfony/http-kernel/HttpKernel.php', 181, 'index', 'App\Controller\OrderController'),
        ];

        $this->assertEquals(
            new Caller(self::CONTROLLER . ':42', 'OrderController.index'),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testAFrameWithNoFileIsSkipped(): void
    {
        $frames = [
            self::frame(null, null, 'call_user_func'),
            self::frame('/srv/app/src/Repository/OrderRepository.php', 12, 'getResult', 'Doctrine\ORM\AbstractQuery'),
            self::frame(self::CONTROLLER, 30, 'latest', 'App\Repository\OrderRepository'),
        ];

        $this->assertEquals(
            new Caller('/srv/app/src/Repository/OrderRepository.php:12', 'OrderRepository.latest'),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testCodeAtTheTopOfAScriptHasNoFunctionName(): void
    {
        $frames = [self::frame('/srv/app/scripts/backfill.php', 7, 'fetchAllAssociative', 'Doctrine\DBAL\Connection')];

        $this->assertEquals(
            new Caller('/srv/app/scripts/backfill.php:7', null),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testAClosureOutsideAnyFunctionHasNoFunctionName(): void
    {
        // A closure written at the top of a worker script, before PHP 8.4 and since.
        foreach (['{closure}', '{closure:/srv/app/bin/worker.php:8}'] as $closure) {
            $frames = [
                self::frame('/srv/app/bin/worker.php', 9, 'fetchOne', 'Doctrine\DBAL\Connection'),
                self::frame('/srv/app/vendor/symfony/console/Command/Command.php', 238, $closure),
            ];

            $this->assertEquals(
                new Caller('/srv/app/bin/worker.php:9', null),
                CallerFinder::fromFrames($frames, self::OWN),
                $closure,
            );
        }
    }

    public function testAClosureIsNamedAfterTheFunctionItsNameGivesSincePhp84(): void
    {
        $cases = [
            '{closure:App\Kernel::boot():8}' => 'Kernel.boot',
            '{closure:{closure:App\Kernel::boot():8}:9}' => 'Kernel.boot',
            '{closure:App\helper():8}' => 'App\helper',
            '{closure:{closure:/srv/app/bin/worker.php:8}:9}' => null,
        ];
        foreach ($cases as $closure => $expected) {
            $frames = [
                self::frame('/srv/app/src/Kernel.php', 10, 'fetchOne', 'Doctrine\DBAL\Connection'),
                self::frame('/srv/app/vendor/doctrine/dbal/src/Connection.php', 950, $closure, 'App\Kernel'),
            ];

            $this->assertEquals(
                new Caller('/srv/app/src/Kernel.php:10', $expected),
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
        // A listener registered in a constructor runs long after the constructor returned.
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
            self::frame('/srv/app/src/helpers.php', 5, 'fetchAllAssociative', 'Doctrine\DBAL\Connection'),
            self::frame('/srv/app/src/Jobs/Report.php', 20, 'load_orders'),
        ];

        $this->assertEquals(
            new Caller('/srv/app/src/helpers.php:5', 'load_orders'),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testEvaluatedCodeIsNotAFile(): void
    {
        $frames = [
            self::frame("/srv/app/vendor/psy/psysh/src/ExecutionLoopClosure.php(53) : eval()'d code", 1, 'find'),
        ];

        $this->assertNull(CallerFinder::fromFrames($frames, self::OWN));
    }

    public function testNoAppFrameIsNoCaller(): void
    {
        $this->assertNull(CallerFinder::fromFrames(self::loadFrames(), self::OWN));
    }

    public function testAWindowsVendorDirectoryIsSkipped(): void
    {
        $frames = [
            self::frame('C:\\app\\vendor\\doctrine\\dbal\\src\\Connection.php', 797, 'prepare'),
            self::frame('C:\\app\\src\\Entity\\Order.php', 12, 'executeQuery'),
        ];

        $this->assertEquals(
            new Caller('C:\\app\\src\\Entity\\Order.php:12', null),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testSymfonysEntryScriptsAreNotTheCaller(): void
    {
        // A query the framework issues itself (a session or a security user refresh) has no
        // app frame but the entry script that booted the request or command.
        foreach (['/srv/app/public/index.php', '/srv/app/bin/console'] as $entry) {
            $frames = [
                self::frame(self::DBAL, 797, 'prepare'),
                self::frame('/srv/app/vendor/symfony/http-foundation/Session/Storage/Handler/PdoSessionHandler.php', 610, 'executeQuery', 'Doctrine\DBAL\Connection'),
                self::frame('/srv/app/vendor/autoload_runtime.php', 32, 'run', 'Symfony\Component\Runtime\Runner\Symfony\HttpKernelRunner'),
                self::frame($entry, 5, 'require_once'),
            ];

            $this->assertNull(CallerFinder::fromFrames($frames, self::OWN), $entry);
        }
    }

    public function testAGeneratedProxyIsSkippedForTheLineThatCalledIt(): void
    {
        // ORM 2's proxies override each public method and initialize there, in a file
        // under the proxy directory, wherever that directory is configured.
        $frames = [
            ...self::loadFrames(),
            self::frame('/tmp/proxies/__CG__AppEntityCustomer.php', 186, '__invoke', 'Closure'),
            self::frame(self::CONTROLLER, 46, 'getName', 'DoctrineProxies\__CG__\App\Entity\Customer'),
            self::frame('/srv/app/vendor/symfony/http-kernel/HttpKernel.php', 181, 'index', 'App\Controller\OrderController'),
        ];

        $this->assertEquals(
            new Caller(self::CONTROLLER . ':46', 'OrderController.index'),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testCodeCompiledIntoSymfonysCacheDirectoryIsSkipped(): void
    {
        // A Twig template compiled to PHP under var/cache, reading a lazy association.
        $frames = [
            ...self::loadFrames(),
            self::frame('/srv/app/var/cache/prod/twig/3f/3f2a9c.php', 57, 'getAttribute', 'Twig\Extension\CoreExtension'),
            self::frame('/srv/app/vendor/twig/twig/src/Template.php', 402, 'doDisplay', '__TwigTemplate_3f2a9c'),
            self::frame(self::CONTROLLER, 51, 'render', 'Symfony\Bundle\FrameworkBundle\Controller\AbstractController'),
            self::frame('/srv/app/vendor/symfony/http-kernel/HttpKernel.php', 181, 'show', 'App\Controller\OrderController'),
        ];

        $this->assertEquals(
            new Caller(self::CONTROLLER . ':51', 'OrderController.show'),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testANativeLazyLoadNamesTheLineThatCalledTheEntityNotTheEntity(): void
    {
        $customer = new \stdClass();
        $frames = [
            ...self::loadFrames(),
            self::nativeTrigger(18, $customer),
            self::frame(self::CONTROLLER, 46, 'getName', 'App\Entity\Customer', $customer),
            self::frame('/srv/app/vendor/symfony/http-kernel/HttpKernel.php', 181, 'index', 'App\Controller\OrderController', new \stdClass()),
        ];

        $this->assertEquals(
            new Caller(self::CONTROLLER . ':46', 'OrderController.index'),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testAGhostLazyLoadNamesTheLineThatCalledTheEntityNotTheEntity(): void
    {
        $customer = new \stdClass();
        $frames = [
            ...self::loadFrames(),
            self::frame('/srv/app/vendor/symfony/var-exporter/LazyGhostTrait.php', 153, 'initialize', 'Symfony\Component\VarExporter\Internal\LazyObjectState', new \stdClass()),
            self::ghostTrigger(18, $customer),
            self::frame(self::CONTROLLER, 46, 'getName', 'App\Entity\Customer', $customer),
        ];

        $this->assertEquals(
            new Caller(self::CONTROLLER . ':46', null),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testALazyLoadStepsOutOfEveryMethodOfTheEntityOnTheStack(): void
    {
        // getFullName() calls getFirstName(), which reads the first property.
        $customer = new \stdClass();
        $frames = [
            ...self::loadFrames(),
            self::nativeTrigger(18, $customer),
            self::frame(self::ENTITY, 25, 'getFirstName', 'App\Entity\Customer', $customer),
            self::frame(self::CONTROLLER, 46, 'getFullName', 'App\Entity\Customer', $customer),
        ];

        $this->assertEquals(
            new Caller(self::CONTROLLER . ':46', null),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testALazyLoadInsideAnotherEntityNamesThatEntitysLine(): void
    {
        // $this->referrer->name inside a Customer: the line that touched the association
        // is in the entity, and it belongs to a different object than the one loading.
        $customer = new \stdClass();
        $referrer = new \stdClass();
        $frames = [
            ...self::loadFrames(),
            self::nativeTrigger(31, $referrer),
            self::frame(self::CONTROLLER, 46, 'getReferrerName', 'App\Entity\Customer', $customer),
        ];

        $this->assertEquals(
            new Caller(self::ENTITY . ':31', 'Customer.getReferrerName'),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testAPublicPropertyReadOutsideTheEntityIsTheCaller(): void
    {
        $customer = new \stdClass();
        $controller = new \stdClass();
        $frames = [
            ...self::loadFrames(),
            self::frame(self::CONTROLLER, 46, '{closure:Doctrine\ORM\Proxy\ProxyFactory::getProxy():259}', 'Doctrine\ORM\Proxy\ProxyFactory', null, [$customer]),
            self::frame('/srv/app/vendor/symfony/http-kernel/HttpKernel.php', 181, 'index', 'App\Controller\OrderController', $controller),
        ];

        $this->assertEquals(
            new Caller(self::CONTROLLER . ':46', 'OrderController.index'),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testAnEntityMethodCalledByALibraryWalksOnToTheAppCode(): void
    {
        // A serializer calls the getter; the app line is the one that asked to serialize.
        $customer = new \stdClass();
        $frames = [
            ...self::loadFrames(),
            self::ghostTrigger(18, $customer),
            self::frame('/srv/app/vendor/symfony/serializer/Normalizer/ObjectNormalizer.php', 140, 'getName', 'App\Entity\Customer', $customer),
            self::frame(self::CONTROLLER, 60, 'normalize', 'Symfony\Component\Serializer\Serializer'),
            self::frame('/srv/app/vendor/symfony/http-kernel/HttpKernel.php', 181, 'export', 'App\Controller\OrderController'),
        ];

        $this->assertEquals(
            new Caller(self::CONTROLLER . ':60', 'OrderController.export'),
            CallerFinder::fromFrames($frames, self::OWN),
        );
    }

    public function testWithNothingAboveTheEntityTheEntityLineIsTheCaller(): void
    {
        $customer = new \stdClass();
        $frames = [
            ...self::loadFrames(),
            self::nativeTrigger(18, $customer),
            self::frame('/srv/app/vendor/symfony/serializer/Normalizer/ObjectNormalizer.php', 140, 'getName', 'App\Entity\Customer', $customer),
        ];

        $this->assertEquals(
            new Caller(self::ENTITY . ':18', 'Customer.getName'),
            CallerFinder::fromFrames($frames, self::OWN),
        );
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

    /** Stands in for `wrapInTransaction()`: calls the closure it is given. */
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
