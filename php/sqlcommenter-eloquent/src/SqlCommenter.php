<?php

namespace QueryDoctor\SqlCommenter\Eloquent;

use Illuminate\Database\Connection;

final class SqlCommenter
{
    /** @var array<string, class-string<Connection>> */
    private const CONNECTIONS = [
        'pgsql' => Connections\PostgresConnection::class,
        'mysql' => Connections\MySqlConnection::class,
        'mariadb' => Connections\MariaDbConnection::class,
        'sqlite' => Connections\SQLiteConnection::class,
        'sqlsrv' => Connections\SqlServerConnection::class,
    ];

    /**
     * Makes Laravel build tagging connections for every driver it ships. A driver the app
     * already gave its own resolver keeps it; that app's connection class can `use
     * TagsStatements` instead.
     */
    public static function register(): void
    {
        foreach (self::CONNECTIONS as $driver => $class) {
            if (Connection::getResolver($driver) === null) {
                Connection::resolverFor($driver, fn ($pdo, $database, $prefix, $config) => new $class($pdo, $database, $prefix, $config));
            }
        }
    }

    public static function tag(string $sql): string
    {
        if (Comments::alreadyHasTrailingComment($sql)) {
            return $sql;
        }
        $tags = ['db_driver' => 'eloquent', ...RouteTags::current()];
        $caller = CallerFinder::find();
        if ($caller !== null) {
            $tags['file'] = $caller->file;
            if ($caller->funcName !== null) {
                $tags['func_name'] = $caller->funcName;
            }
        }
        return Comments::append($sql, Comments::serialize($tags));
    }
}
