<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Tests\EndToEnd;

/**
 * Without a database the end-to-end tests are skipped, so a run without one stays green. CI sets
 * SQLCOMMENTER_REQUIRE_PG, and there a missing database fails the run instead.
 */
trait NeedsPostgres
{
    private function skipWithoutPostgres(): void
    {
        if (getenv('SQLCOMMENTER_REQUIRE_PG')) {
            $this->fail('SQLCOMMENTER_REQUIRE_PG is set, but SQLCOMMENTER_PG names no database');
        }
        $this->markTestSkipped('SQLCOMMENTER_PG is not set');
    }
}
