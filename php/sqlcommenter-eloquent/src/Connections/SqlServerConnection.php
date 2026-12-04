<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Connections;

use QueryDoctor\SqlCommenter\Eloquent\TagsStatements;

final class SqlServerConnection extends \Illuminate\Database\SqlServerConnection
{
    use TagsStatements;
}
