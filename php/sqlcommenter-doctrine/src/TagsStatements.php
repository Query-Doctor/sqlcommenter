<?php

namespace QueryDoctor\SqlCommenter\Doctrine;

use Doctrine\DBAL\Driver\Result;
use Doctrine\DBAL\Driver\Statement;

/** `prepare`, `query` and `exec` are the only ways a statement reaches a DBAL driver. */
trait TagsStatements
{
    public function prepare(string $sql): Statement
    {
        return parent::prepare(SqlCommenter::tag($sql));
    }

    public function query(string $sql): Result
    {
        return parent::query(SqlCommenter::tag($sql));
    }
}
