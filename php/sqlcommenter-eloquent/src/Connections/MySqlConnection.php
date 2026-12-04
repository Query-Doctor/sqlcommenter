<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Connections;

use QueryDoctor\SqlCommenter\Eloquent\TagsStatements;

final class MySqlConnection extends \Illuminate\Database\MySqlConnection
{
    use TagsStatements;
}
