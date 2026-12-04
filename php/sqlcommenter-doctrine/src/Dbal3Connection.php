<?php

namespace QueryDoctor\SqlCommenter\Doctrine;

use Doctrine\DBAL\Driver\Middleware\AbstractConnectionMiddleware;

/** @internal */
final class Dbal3Connection extends AbstractConnectionMiddleware
{
    use TagsStatements;

    public function exec(string $sql): int
    {
        return parent::exec(SqlCommenter::tag($sql));
    }
}
