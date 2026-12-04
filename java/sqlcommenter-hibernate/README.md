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

A query issued at line 42 of `com/acme/orders/OrderService.java`, inside `list`, reaches
Postgres as:

```sql
select ... /*db_driver='hibernate',file='com%2Facme%2Forders%2FOrderService.java%3A42',func_name='OrderService.list'*/
```

The values are encoded the way the Node packages in this repository encode them, so a reader of
one reads the other.

## What it tags

- `file`: the source file and line of the first stack frame that is your code. Frames from
  Hibernate, Spring, JPA, the JDBC driver, HikariCP, the JDK, Kotlin's standard library and
  generated proxy classes are skipped. A Java stack frame carries the file name but no directory,
  so the path is built from the class's package. When the class was loaded from a build
  directory rather than a jar, the source set comes first: `src/test/java/...` for a class in
  `target/test-classes` or `build/classes/java/test`. That is what lets a reader tell a query from
  a test helper apart from one the app runs. There is no column.
- `func_name`: `SimpleClassName.method`. A lambda is named after the method that holds it.
- `db_driver`: always `hibernate`.

A lazy load is tagged with the line that touched the association, so an N+1 names the loop that
causes it. A statement that already ends in a comment is sent unchanged.

The comment differs per call site, so a query issued from several places reaches the JDBC driver
as several SQL strings, each with its own entry in the driver's prepared-statement cache. Repeated
calls from one place share one string. pg_stat_statements ignores comments when it groups
queries, so its entries do not multiply.

## Versions

Java 17 or later. Tested with Hibernate 7.4 (Spring Boot 4.x) and 6.6 (Spring Boot 3.5), on
JDK 17 and 25, against Postgres 17.

## Tests

```shell
mvn test               # Hibernate 7
mvn test -Phibernate6  # Hibernate 6.6
```

The end-to-end tests need a Postgres with `pg_stat_statements` loaded, named in
`SQLCOMMENTER_PG` as `user:password@host:port/db`; without it they are skipped.
