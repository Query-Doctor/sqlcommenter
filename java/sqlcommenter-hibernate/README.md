# sqlcommenter-hibernate

Adds a [SQLCommenter](https://google.github.io/sqlcommenter/) comment to every statement
Hibernate sends, naming the file, line and method in your code that issued it.

Register the inspector with Hibernate:

```properties
hibernate.session_factory.statement_inspector=com.querydoctor.sqlcommenter.hibernate.SqlCommenterStatementInspector
```

In Spring Boot, put the same setting under `spring.jpa.properties`:

```properties
spring.jpa.properties.hibernate.session_factory.statement_inspector=com.querydoctor.sqlcommenter.hibernate.SqlCommenterStatementInspector
```

A query issued at line 42 of `services/orders/src/main/java/com/acme/orders/OrderService.java`,
inside `list`, reaches Postgres from your jar as:

```sql
select ... /*db_driver='hibernate',file='services%2Forders%2Fsrc%2Fmain%2Fjava%2Fcom%2Facme%2Forders%2FOrderService.java%3A42',func_name='OrderService.list'*/
```

The jar needs [sqlcommenter-source-index](../sqlcommenter-source-index/README.md) in its build
for that path; see `file` below.

The values are encoded the way the Node packages in this repository encode them, so a reader of
one reads the other.

## What it tags

- `file`: the source file and line of the first stack frame that is your code. Frames from
  Hibernate, Spring, JPA, the JDBC driver, HikariCP, the JDK, Kotlin's standard library and
  generated proxy classes are skipped. A stack frame names the source file but not its
  directory, so the path is found one of two ways:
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
- `db_driver`: always `hibernate`.
- In a Spring MVC request that [sqlcommenter-spring](../sqlcommenter-java/README.md)'s interceptor
  saw: `action`, `controller`, `framework`, `method` and `route`, plus `traceparent` and
  `tracestate` when the request had a sampled OpenTelemetry span. They are read from a request
  attribute, so this package does not depend on sqlcommenter-spring, and spring-web is only read
  when the app has it.

A lazy load is tagged with the line that touched the association, so an N+1 names the loop that
causes it. A statement that already ends in a comment is sent unchanged.

Hibernate holds most writes until it flushes, at commit or before a query, and in a
`@Transactional` service the commit runs in Spring's proxy, where the first frame of your code is
whoever called the service. So an INSERT, UPDATE or DELETE queued by `persist`, `merge` or
`remove` is tagged with the line that made that call, not the line that flushed it. An UPDATE
Hibernate finds by dirty checking, after a field changed with no `merge`, has no such call and
keeps the line that flushed it, as do the rows Hibernate writes for a collection, such as an
`@ElementCollection`. The package registers a Hibernate `Integrator` for this; it acts
only on a session factory whose statement inspector is `SqlCommenterStatementInspector`.

The comment differs per call site, so a query issued from several places reaches the JDBC driver
as several SQL strings, each with its own entry in the driver's prepared-statement cache. Repeated
calls from one place share one string, unless sqlcommenter-spring adds request tags: then each
route gets its own string, and a `traceparent` makes a new one on every request, which the driver
never reuses. pg_stat_statements ignores comments when it groups
queries, so its entries do not multiply.

## Limits

- An identity id on Postgres (`@GeneratedValue(strategy = GenerationType.IDENTITY)`, a `serial`
  column): by default Hibernate asks the JDBC driver for the generated key, and the driver
  appends `RETURNING *` after the comment. The comment then no longer ends the statement, and
  Query Doctor does not read it. Set `hibernate.jdbc.use_get_generated_keys=false` and Hibernate
  writes `returning id` itself, before the comment.

## Versions

Java 17 or later. Tested with Hibernate 7.4 (Spring Boot 4.x) and 6.6 (Spring Boot 3.5), on
JDK 17 and 25, against Postgres 17.

## Tests

```shell
mvn test               # Hibernate 7
mvn test -Phibernate6  # Hibernate 6.6
```

The end-to-end tests need a Postgres with `pg_stat_statements` loaded, named in
`SQLCOMMENTER_PG` as `user:password@host:port/db`; without it they are skipped, or fail when
`SQLCOMMENTER_REQUIRE_PG` is set, as CI sets it.
