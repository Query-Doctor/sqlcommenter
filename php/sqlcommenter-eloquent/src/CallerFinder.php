<?php

namespace QueryDoctor\SqlCommenter\Eloquent;

use ReflectionClass;
use ReflectionException;
use ReflectionFunction;
use ReflectionFunctionAbstract;
use ReflectionMethod;

/** Finds the application code that issued a statement. */
final class CallerFinder
{
    /** @var array<string, ?string> */
    private static array $holdersInClasses = [];

    public static function find(): ?Caller
    {
        return self::fromFrames(
            debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS),
            __DIR__ . DIRECTORY_SEPARATOR,
        );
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
        foreach ($frames as $index => $frame) {
            $file = $frame['file'] ?? null;
            if ($file === null || !self::isAppFile($file, $ownDirectory)) {
                continue;
            }
            return new Caller($file . ':' . $frame['line'], self::funcName($frames, $index));
        }
        return null;
    }

    private static function isAppFile(string $file, string $ownDirectory): bool
    {
        // `…/ExecutionLoopClosure.php(53) : eval()'d code` and the like are not files.
        if (str_contains($file, "eval()'d code")) {
            return false;
        }
        $path = str_replace('\\', '/', $file);
        // Laravel's entry scripts only boot the app. When one is the nearest frame, the
        // framework issued the query itself (a session or auth lookup), so nothing in the
        // app did; naming the entry script would point every such query at one line.
        if (str_ends_with($path, '/public/index.php') || str_ends_with($path, '/artisan')) {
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
        // closure's own name says which: `{closure:App\Jobs\Report::handle():12}`.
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
     * `{closure:App\Jobs\Report::handle():12}`, `{closure:App\helper():12}`, nested as
     * `{closure:{closure:…():12}:13}`, or `{closure:/srv/app/routes/web.php:9}` when the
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
     * The closure was called while its holder ran, as with `DB::transaction(fn () => …)`: the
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
     * The closure outlived the call that made it, as a model event registered in `booted()`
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
