<?php

namespace QueryDoctor\SqlCommenter\Doctrine;

use ReflectionClass;
use ReflectionException;
use ReflectionFunction;
use ReflectionFunctionAbstract;
use ReflectionMethod;

/** Finds the application code that issued a statement. */
final class CallerFinder
{
    private const GHOST_ACCESSORS = ['__get', '__set', '__isset', '__unset'];

    /** @var array<string, ?string> */
    private static array $holdersInClasses = [];

    public static function find(): ?Caller
    {
        $frames = debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS | DEBUG_BACKTRACE_PROVIDE_OBJECT);
        $own = __DIR__ . DIRECTORY_SEPARATOR;
        foreach ($frames as $frame) {
            if (self::isNativeInitializer($frame) && self::isAppFile($frame['file'] ?? null, $own)) {
                // Only a native lazy load needs the initializer's argument to know which
                // entity is loading, so only a lazy load pays for collecting arguments.
                $frames = debug_backtrace(DEBUG_BACKTRACE_PROVIDE_OBJECT);
                break;
            }
        }
        return self::fromFrames($frames, $own);
    }

    /**
     * A backtrace frame's `file` and `line` are where the call was made; its `class` and
     * `function` are what was called. So the caller's location is the first app frame, and
     * the function it sits in is named by the frame after it.
     *
     * @param list<array<string, mixed>> $frames
     */
    public static function fromFrames(array $frames, string $ownDirectory): ?Caller
    {
        $fallback = null;
        $count = count($frames);
        for ($index = 0; $index < $count; $index++) {
            if (!self::isAppFile($frames[$index]['file'] ?? null, $ownDirectory)) {
                continue;
            }
            $entity = self::lazyEntity($frames[$index]);
            if ($entity !== null && ($frames[$index + 1]['object'] ?? null) === $entity) {
                // The entity's own method read a property and set off its lazy load. That
                // line is the same for every load of the entity; the line that called the
                // method is the one that touched the association. Step out of every method
                // of that entity on the stack.
                $fallback ??= self::callerAt($frames, $index);
                while (($frames[$index + 1]['object'] ?? null) === $entity) {
                    $index++;
                }
                $index--;
                continue;
            }
            return self::callerAt($frames, $index);
        }
        return $fallback;
    }

    /** @param list<array<string, mixed>> $frames */
    private static function callerAt(array $frames, int $index): Caller
    {
        return new Caller($frames[$index]['file'] . ':' . $frames[$index]['line'], self::funcName($frames, $index));
    }

    /**
     * The entity a frame starts loading, when the frame is Doctrine's lazy-load initializer
     * running because code at the frame's location read one of the entity's properties.
     */
    private static function lazyEntity(array $frame): ?object
    {
        if (self::isNativeInitializer($frame)) {
            $entity = $frame['args'][0] ?? null;
            return is_object($entity) ? $entity : null;
        }
        $class = $frame['class'] ?? '';
        if (str_contains($class, '\\__CG__\\') && in_array($frame['function'], self::GHOST_ACCESSORS, true)) {
            return $frame['object'] ?? null;
        }
        return null;
    }

    /** ORM 3 on PHP 8.4 with native lazy objects: PHP calls this closure itself. */
    private static function isNativeInitializer(array $frame): bool
    {
        return str_starts_with($frame['class'] ?? '', 'Doctrine\\ORM\\Proxy\\')
            && str_starts_with($frame['function'], '{closure');
    }

    private static function isAppFile(?string $file, string $ownDirectory): bool
    {
        // `…/ExecutionLoopClosure.php(53) : eval()'d code` and the like are not files.
        if ($file === null || str_contains($file, "eval()'d code")) {
            return false;
        }
        $path = str_replace('\\', '/', $file);
        // Symfony's entry scripts only boot the app. When one is the nearest frame, the
        // framework issued the query itself (a session or a user refresh), so nothing in
        // the app did; naming the entry script would point every such query at one line.
        if (str_ends_with($path, '/public/index.php') || str_ends_with($path, '/bin/console')) {
            return false;
        }
        // Doctrine writes a proxy class per entity to `__CG__<class>.php` in whatever proxy
        // directory the app configured. Symfony compiles its container, lazy services and
        // Twig templates under `var/cache/`, by hashed names no one can search for.
        if (str_starts_with(basename($path), '__CG__') || str_contains($path, '/var/cache/')) {
            return false;
        }
        return !str_contains($path, '/vendor/')
            && !str_starts_with($path, str_replace('\\', '/', $ownDirectory));
    }

    /** The function holding the call site at `$frames[$index]`, named by the frame after it. */
    private static function funcName(array $frames, int $index): ?string
    {
        $enclosing = $frames[$index + 1] ?? null;
        $function = $enclosing['function'] ?? null;
        // At the top of a script, or of a file it includes, there is no function to name.
        if ($function === null || in_array($function, ['include', 'include_once', 'require', 'require_once'], true)) {
            return null;
        }
        if (!str_contains($function, '{closure')) {
            return self::name($enclosing['class'] ?? null, $function);
        }
        // SPEC.md 2.2 names a closure after the function that holds it. Since PHP 8.4 the
        // closure's own name says which: `{closure:App\Service\Report::build():12}`.
        if (str_starts_with($function, '{closure:')) {
            return self::holderInName($function, $enclosing['class'] ?? null);
        }
        // Before 8.4 it is only `{closure}` or `App\{closure}`, so the holder is the method or
        // function whose lines contain the call site.
        $file = $frames[$index]['file'];
        $line = $frames[$index]['line'];
        return self::holderOnStack($frames, $index, $file, $line)
            ?? self::holderInClass($enclosing['class'] ?? null, $file, $line);
    }

    /**
     * `{closure:App\Service\Report::build():12}`, `{closure:App\helper():12}`, nested as
     * `{closure:{closure:…():12}:13}`, or `{closure:/srv/app/bin/worker.php:9}` when the
     * closure was written outside any function.
     */
    private static function holderInName(string $closure, ?string $scope): ?string
    {
        $holder = $closure;
        while (preg_match('/^\{closure:(.*):\d+\}$/s', $holder, $match)) {
            $holder = $match[1];
        }
        if (!str_ends_with($holder, '()')) {
            return null;
        }
        $holder = substr($holder, 0, -2);
        $separator = strpos($holder, '::');
        if ($separator === false) {
            return $holder;
        }
        $class = substr($holder, 0, $separator);
        // PHP reports a trait's method under the class using the trait, so a closure in it
        // is named after that class too.
        if ($scope !== null && trait_exists($class, false)) {
            $class = $scope;
        }
        return self::name($class, substr($holder, $separator + 2));
    }

    /**
     * The closure was called while its holder ran, as with `wrapInTransaction(fn () => …)`: the
     * holder is a frame further out. A frame whose function was called from `$file` is one
     * whose body is in `$file`, so only those are worth reflecting on.
     */
    private static function holderOnStack(array $frames, int $index, string $file, int $line): ?string
    {
        $count = count($frames);
        for ($outer = $index + 2; $outer < $count; $outer++) {
            $function = $frames[$outer]['function'] ?? '';
            if (($frames[$outer - 1]['file'] ?? null) !== $file || str_contains($function, '{closure')) {
                continue;
            }
            $class = $frames[$outer]['class'] ?? null;
            try {
                $holder = $class !== null ? new ReflectionMethod($class, $function) : new ReflectionFunction($function);
            } catch (ReflectionException) {
                continue;
            }
            if (self::contains($holder, $file, $line)) {
                return self::name($class, $function);
            }
        }
        return null;
    }

    /**
     * The closure outlived the call that made it, as a listener registered in a constructor
     * does: its holder is one of the methods of the class it was written in.
     */
    private static function holderInClass(?string $class, string $file, int $line): ?string
    {
        if ($class === null) {
            return null;
        }
        $key = $class . '|' . $file . ':' . $line;
        if (!array_key_exists($key, self::$holdersInClasses)) {
            self::$holdersInClasses[$key] = null;
            try {
                foreach ((new ReflectionClass($class))->getMethods() as $method) {
                    if (self::contains($method, $file, $line)) {
                        self::$holdersInClasses[$key] = self::name($class, $method->name);
                        break;
                    }
                }
            } catch (ReflectionException) {
            }
        }
        return self::$holdersInClasses[$key];
    }

    private static function contains(ReflectionFunctionAbstract $function, string $file, int $line): bool
    {
        return $function->getFileName() === $file
            && $function->getStartLine() <= $line
            && $line <= $function->getEndLine();
    }

    private static function name(?string $class, string $function): string
    {
        if ($class === null) {
            return $function;
        }
        $short = substr($class, (int) strrpos('\\' . $class, '\\'));
        return $short . '.' . $function;
    }
}
