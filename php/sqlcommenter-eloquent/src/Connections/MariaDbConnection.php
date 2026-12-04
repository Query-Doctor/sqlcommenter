<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Connections;

use QueryDoctor\SqlCommenter\Eloquent\TagsStatements;

final class MariaDbConnection extends \Illuminate\Database\MariaDbConnection
{
    use TagsStatements;
}
