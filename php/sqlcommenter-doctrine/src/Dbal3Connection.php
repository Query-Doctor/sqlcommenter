<?php

namespace QueryDoctor\SqlCommenter\Doctrine;

use Doctrine\DBAL\Driver\Connection;
use Doctrine\DBAL\Driver\Middleware\AbstractConnectionMiddleware;

/** @internal */
final class Dbal3Connection extends AbstractConnectionMiddleware
{
    use TagsStatements;

    public function __construct(Connection $wrappedConnection, private readonly ?RouteTags $routeTags)
    {
        parent::__construct($wrappedConnection);
    }

    public function exec(string $sql): int
    {
        return parent::exec($this->tag($sql));
    }
}
