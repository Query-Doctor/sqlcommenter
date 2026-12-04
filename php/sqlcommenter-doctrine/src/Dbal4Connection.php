<?php

namespace QueryDoctor\SqlCommenter\Doctrine;

use Doctrine\DBAL\Driver\Middleware\AbstractConnectionMiddleware;

/** @internal */
final class Dbal4Connection extends AbstractConnectionMiddleware
{
    use TagsStatements;

    public function exec(string $sql): int|string
    {
        return parent::exec(SqlCommenter::tag($sql));
    }
}
