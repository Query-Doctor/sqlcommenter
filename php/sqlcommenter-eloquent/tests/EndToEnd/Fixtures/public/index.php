<?php

// An entry script, as Laravel's `public/index.php` is: when the framework sends a statement of
// its own, such as a session lookup, this is the only file outside vendor/ on the stack.

use Illuminate\Database\Capsule\Manager as Capsule;
use QueryDoctor\SqlCommenter\Eloquent\SqlCommenter;

require __DIR__ . '/../../../../vendor/autoload.php';

SqlCommenter::register();
$url = parse_url('pgsql://' . getenv('SQLCOMMENTER_PG'));
$capsule = new Capsule();
$capsule->addConnection([
    'driver' => 'pgsql',
    'host' => $url['host'],
    'port' => $url['port'] ?? 5432,
    'database' => ltrim($url['path'], '/'),
    'username' => urldecode($url['user']),
    'password' => urldecode($url['pass'] ?? ''),
]);
exit($capsule->getConnection()->getSchemaBuilder()->hasTable('sqlc_customer') ? 0 : 1);
