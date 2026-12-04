<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Tests\Unit;

use Illuminate\Container\Container;
use Illuminate\Database\Connection;
use PHPUnit\Framework\TestCase;
use QueryDoctor\SqlCommenter\Eloquent\Connections\PostgresConnection;
use QueryDoctor\SqlCommenter\Eloquent\SqlCommenterServiceProvider;

final class SqlCommenterServiceProviderTest extends TestCase
{
    private array $saved = [];

    protected function setUp(): void
    {
        foreach (['pgsql', 'mysql', 'mariadb', 'sqlite', 'sqlsrv'] as $driver) {
            $this->saved[$driver] = Connection::getResolver($driver);
        }
        self::setResolvers(array_fill_keys(array_keys($this->saved), null));
    }

    protected function tearDown(): void
    {
        self::setResolvers($this->saved);
    }

    private static function setResolvers(array $resolvers): void
    {
        $property = new \ReflectionProperty(Connection::class, 'resolvers');
        $all = $property->getValue();
        foreach ($resolvers as $driver => $resolver) {
            if ($resolver === null) {
                unset($all[$driver]);
            } else {
                $all[$driver] = $resolver;
            }
        }
        $property->setValue(null, $all);
    }

    public function testRegisteringResolvesPostgresToTheTaggingConnection(): void
    {
        (new SqlCommenterServiceProvider(new Container()))->register();

        $connection = Connection::getResolver('pgsql')(fn () => null, 'db', '', ['name' => 'pgsql']);

        $this->assertInstanceOf(PostgresConnection::class, $connection);
    }

    public function testAResolverTheAppAlreadyRegisteredIsKept(): void
    {
        $own = fn () => 'the app\'s own connection';
        Connection::resolverFor('pgsql', $own);

        (new SqlCommenterServiceProvider(new Container()))->register();

        $this->assertSame($own, Connection::getResolver('pgsql'));
        $this->assertNotNull(Connection::getResolver('mysql'));
    }
}
