<?php

// An entry script, as Symfony's `public/index.php` is: when the framework sends a statement of
// its own, such as a user refresh, this is the only file outside vendor/ on the stack.

use Doctrine\DBAL\Configuration;
use Doctrine\DBAL\DriverManager;
use QueryDoctor\SqlCommenter\Doctrine\Middleware;

require __DIR__ . '/../../../../vendor/autoload.php';

$url = parse_url('pgsql://' . getenv('SQLCOMMENTER_PG'));
$config = new Configuration();
$config->setMiddlewares([new Middleware()]);
$connection = DriverManager::getConnection([
    'driver' => 'pdo_pgsql',
    'host' => $url['host'],
    'port' => $url['port'] ?? 5432,
    'dbname' => ltrim($url['path'], '/'),
    'user' => urldecode($url['user']),
    'password' => urldecode($url['pass'] ?? ''),
], $config);
exit($connection->createSchemaManager()->tablesExist(['sqlc_customer']) ? 0 : 1);
