<?php

namespace QueryDoctor\SqlCommenter\Doctrine;

/** Finds the application code that issued a statement. */
final class CallerFinder
{
    private const GHOST_ACCESSORS = ['__get', '__set', '__isset', '__unset'];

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
        return new Caller($frames[$index]['file'] . ':' . $frames[$index]['line'], self::funcName($frames[$index + 1] ?? null));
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

    private static function funcName(?array $enclosing): ?string
    {
        $function = $enclosing['function'] ?? null;
        // A closure (`App\Controller\{closure}` before PHP 8.4, `{closure:…}` since),
        // `include`, `require`: nothing to search for.
        if ($function === null || str_contains($function, '{closure')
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
