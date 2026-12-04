<?php

namespace QueryDoctor\SqlCommenter\Eloquent;

/** Finds the application code that issued a statement. */
final class CallerFinder
{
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
            return new Caller($file . ':' . $frame['line'], self::funcName($frames[$index + 1] ?? null));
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

    private static function funcName(?array $enclosing): ?string
    {
        $function = $enclosing['function'] ?? null;
        // `{closure}` (or `{closure:…}` since PHP 8.4), `include`, `require`: nothing to search for.
        if ($function === null || str_starts_with($function, '{')
            || in_array($function, ['include', 'include_once', 'require', 'require_once'], true)) {
            return null;
        }
        $class = $enclosing['class'] ?? null;
        if ($class === null) {
            return $function;
        }
        $short = substr($class, (int) strrpos('\\' . $class, '\\'));
        return $short . '.' . $function;
    }
}
