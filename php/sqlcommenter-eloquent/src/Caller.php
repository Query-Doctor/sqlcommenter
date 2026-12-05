<?php

namespace QueryDoctor\SqlCommenter\Eloquent;

/** The application code that issued a statement. */
final class Caller
{
    public function __construct(
        /** `path:line`. PHP has no column. */
        public readonly string $file,
        /** `ShortClass.method` or a function name, a closure's holder for a closure; null at the top of a script. */
        public readonly ?string $funcName,
    ) {
    }
}
