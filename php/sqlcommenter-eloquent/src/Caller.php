<?php

namespace QueryDoctor\SqlCommenter\Eloquent;

/** The application code that issued a statement. */
final class Caller
{
    public function __construct(
        /** `path:line`. PHP has no column. */
        public readonly string $file,
        /** `ShortClass.method` or a function name; null at the top of a script and in closures. */
        public readonly ?string $funcName,
    ) {
    }
}
