<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Connections;

use QueryDoctor\SqlCommenter\Eloquent\TagsStatements;

final class SQLiteConnection extends \Illuminate\Database\SQLiteConnection
{
    use TagsStatements;
}
