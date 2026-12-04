<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Connections;

use QueryDoctor\SqlCommenter\Eloquent\TagsStatements;

final class PostgresConnection extends \Illuminate\Database\PostgresConnection
{
    use TagsStatements;
}
