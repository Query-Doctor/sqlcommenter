<?php

namespace QueryDoctor\SqlCommenter\Eloquent;

use Closure;

/**
 * Tags the SQL a connection hands to PDO. Laravel's query log, `DB::listen` and query
 * exceptions keep the statement as the app wrote it; only the database sees the comment.
 */
trait TagsStatements
{
    protected function runQueryCallback($query, $bindings, Closure $callback)
    {
        return parent::runQueryCallback(
            $query,
            $bindings,
            fn ($query, ...$rest) => $callback(SqlCommenter::tag($query), ...$rest),
        );
    }
}
