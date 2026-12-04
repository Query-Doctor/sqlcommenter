<?php

namespace QueryDoctor\SqlCommenter\Eloquent;

use Illuminate\Support\ServiceProvider;

/** Auto-discovered by Laravel; connections are built lazily, so registering here is early enough. */
final class SqlCommenterServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        SqlCommenter::register();
    }
}
