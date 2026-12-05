# sqlcommenter-mybatis

Adds a [SQLCommenter](https://google.github.io/sqlcommenter/) comment to every statement
MyBatis sends, naming the file, line and method in your code that issued it.

## Setup

Register the interceptor as a plugin in `mybatis-config.xml`:

```xml
<plugins>
  <plugin interceptor="com.querydoctor.sqlcommenter.mybatis.SqlCommenterInterceptor"/>
</plugins>
```

Or on a `Configuration` you build in code:

```java
configuration.addInterceptor(new SqlCommenterInterceptor());
```

With mybatis-spring-boot-starter, declare it as a bean. The starter's auto-configuration hands
every `Interceptor` bean to the `SqlSessionFactory` it builds:

```java
@Bean
SqlCommenterInterceptor sqlCommenterInterceptor() {
  return new SqlCommenterInterceptor();
}
```

If your app defines its own `SqlSessionFactory` bean, the starter does not build one, and you add
the interceptor to that factory yourself (`SqlSessionFactoryBean.setPlugins`).

A query issued at line 42 of `services/orders/src/main/java/com/acme/orders/OrderService.java`,
inside `list`, reaches Postgres from your jar as:

```sql
select ... /*db_driver='mybatis',file='services%2Forders%2Fsrc%2Fmain%2Fjava%2Fcom%2Facme%2Forders%2FOrderService.java%3A42',func_name='OrderService.list'*/
```

The jar needs [sqlcommenter-source-index](../sqlcommenter-source-index/README.md) in its build
for that path; see `file` below.

The values are encoded the way the Node packages in this repository encode them, so a reader of
one reads the other.

## What it tags

- `file`: the source file and line of the first stack frame that is your code. Frames from
  MyBatis, mybatis-spring, MyBatis-Plus, PageHelper, Spring, JDBC drivers, connection pools, the
  JDK, Kotlin's standard library and generated proxy classes (the mapper interface's JDK proxy,
  MyBatis's lazy-loading proxies) are skipped, so a call to `orderMapper.findById(1)` names the
  line that called the mapper. A stack frame names the source file but not its directory, so
  the path is found one of two ways:
  - A class loaded from a build directory (`target/classes`, `target/test-classes`,
    `build/classes/<language>/<set>`) gets the absolute path of its source file in the module,
    such as `/home/me/shop/services/orders/src/test/java/com/acme/OrderServiceTest.java`, once
    the file is found on disk. A query from a test helper then reads as one, since its path holds
    `src/test/`.
  - A class loaded from a jar gets its path from the repository root, read from the index that
    [sqlcommenter-source-index](../sqlcommenter-source-index/README.md) writes into the jar.

  With neither, `file` is left out and `func_name` is still sent. The package path alone
  (`com/acme/OrderService.java`) cannot be opened and can name two files, which is why
  [SPEC.md](../../SPEC.md) section 2.1 forbids it. There is no column.
- `func_name`: `SimpleClassName.method`. A lambda is named after the method that holds it.
- `db_driver`: always `mybatis`.
- In a Spring MVC request that [sqlcommenter-spring](../sqlcommenter-java/README.md)'s interceptor
  saw: `action`, `controller`, `framework`, `method` and `route`, plus `traceparent` and
  `tracestate` when the request had a sampled OpenTelemetry span. They are read from a request
  attribute, so this package does not depend on sqlcommenter-spring, and spring-web is only read
  when the app has it.

A lazy-loaded association (`fetchType="lazy"`) is tagged with the line that touched it, so an
N+1 names the loop that causes it. A statement that already ends in a comment is sent unchanged.

The interceptor hooks `StatementHandler.prepare` and gives MyBatis a connection that appends the
comment to the SQL it prepares or executes. The SQL MyBatis keeps (`BoundSql`) is not changed, so
its local cache, statement reuse and batching key on the same text as without the interceptor.

The comment differs per call site, so a query issued from several places reaches the JDBC driver
as several SQL strings, each with its own entry in the driver's prepared-statement cache. Repeated
calls from one place share one string, unless sqlcommenter-spring adds request tags: then each
route gets its own string, and a `traceparent` makes a new one on every request, which the driver
never reuses. pg_stat_statements ignores comments when it groups
queries, so its entries do not multiply.

## Limits

- `useGeneratedKeys` on Postgres: MyBatis asks the driver for the generated keys, and the
  Postgres JDBC driver appends `RETURNING` after the comment. The comment then no longer ends the
  statement, and Query Doctor does not read it.
- `statementType="CALLABLE"` with JDBC escape syntax (`{call fn(#{id})}`) on Postgres: the JDBC
  driver rewrites the call into a `select` and drops what follows the closing brace, so the
  statement runs without the comment.
- `ExecutorType.REUSE` keeps one JDBC statement per SQL text for the life of a session, so a
  second call site in the same session sends the statement the first one prepared, with the
  first one's line.
- `ExecutorType.BATCH` sends consecutive identical statements as one JDBC batch, tagged with the
  line that started it.
- `SqlRunner` and SQL run on `SqlSession.getConnection()` bypass MyBatis plugins and are not
  tagged.

## Versions

Java 17 or later. Tested with MyBatis 3.6.0 (mybatis-spring-boot-starter 4.1, Spring Boot 4.1)
and MyBatis 3.5.19 (starter 3.0.5, Spring Boot 3.5), on JDK 17 and 25, against Postgres 17.

## Tests

```shell
mvn test              # MyBatis 3.6
mvn test -Pmybatis35  # MyBatis 3.5
```

The end-to-end tests need a Postgres with `pg_stat_statements` loaded, named in
`SQLCOMMENTER_PG` as `user:password@host:port/db`; without it they are skipped, unless
`SQLCOMMENTER_REQUIRE_PG` is set, as CI sets it, and then they fail.
