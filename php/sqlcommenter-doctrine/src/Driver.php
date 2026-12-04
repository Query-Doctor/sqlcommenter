<?php

namespace QueryDoctor\SqlCommenter\Doctrine;

use Doctrine\DBAL\Driver as DriverInterface;
use Doctrine\DBAL\Driver\Connection as DriverConnection;
use Doctrine\DBAL\Driver\Middleware\AbstractDriverMiddleware;
use ReflectionMethod;
use SensitiveParameter;

final class Driver extends AbstractDriverMiddleware
{
    private static ?bool $dbal3 = null;

    public function __construct(DriverInterface $wrappedDriver, private readonly ?RouteTags $routeTags = null)
    {
        parent::__construct($wrappedDriver);
    }

    public function connect(
        #[SensitiveParameter]
        array $params,
    ): DriverConnection {
        $connection = parent::connect($params);
        // DBAL 4 widened `exec()` to `int|string`, and no single override satisfies both
        // majors, so each gets its own connection class.
        self::$dbal3 ??= (string) (new ReflectionMethod(DriverConnection::class, 'exec'))->getReturnType() === 'int';
        return self::$dbal3 ? new Dbal3Connection($connection, $this->routeTags) : new Dbal4Connection($connection, $this->routeTags);
    }
}
