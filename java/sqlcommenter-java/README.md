# sqlcommenter-spring

Records which controller method and route each Spring MVC request reached, so the
[SQLCommenter](https://google.github.io/sqlcommenter/) comment that
[sqlcommenter-hibernate](../sqlcommenter-hibernate/README.md) or
[sqlcommenter-mybatis](../sqlcommenter-mybatis/README.md) adds to a statement names the route next
to the file and line that issued it.

Register the interceptor:

```java
import com.querydoctor.sqlcommenter.spring.SqlCommenterHandlerInterceptor;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
public class WebConfig implements WebMvcConfigurer {
  @Override
  public void addInterceptors(InterceptorRegistry registry) {
    registry.addInterceptor(new SqlCommenterHandlerInterceptor());
  }
}
```

Then register the package for your ORM, as its README shows. This package sends no SQL itself.

A request to `GET /customers/1`, handled by `ShopController.customer` mapped at
`/customers/{id}`, whose repository call sits at line 19, reaches Postgres as:

```sql
select c1_0.id,c1_0.name from sqlc_spring_customer c1_0 where c1_0.id=$1/*action='customer',controller='Shop',db_driver='hibernate',file='src%2Fmain%2Fjava%2Fcom%2Facme%2Fshop%2FShopController.java%3A19',framework='spring',func_name='ShopController.customer',method='GET',route='%2Fcustomers%2F%7Bid%7D'*/
```

## What it records

- `action`: the controller method's name.
- `controller`: the controller's simple class name, with `Controller` removed; left out when
  nothing remains.
- `framework`: always `spring`.
- `method`: the HTTP method, `GET`.
- `route`: the mapping pattern that matched, `/customers/{id}`, not the URL. A class-level
  `@RequestMapping` is part of the pattern. The app's context path comes first, then the
  DispatcherServlet's path when it has one: with `server.servlet.context-path=/shop` and
  `spring.mvc.servlet.path=/mvc`, the route is `/shop/mvc/customers/{id}`.
- `traceparent` and `tracestate`: when OpenTelemetry is on the classpath and its current span is
  sampled. They are read once, when the request reaches the controller, so `traceparent` names the
  request's span rather than one span per statement. A `traceparent` makes every request's SQL
  text unique, so the JDBC driver cannot reuse a prepared statement from one request to the next.

`db_driver`, `file` and `func_name` come from the ORM package, and a request tag cannot replace
them.

A statement sent before the interceptor runs, in a servlet filter for example, carries the
request's `method` and no route, as does a statement in a request no controller method serves,
such as a static resource, a functional endpoint or a URL nothing matches. Nothing of the URL is
sent. This needs the request bound to the thread: Spring Boot's `RequestContextFilter` binds it
ahead of the app's own filters, and without Spring Boot you register that filter first. A statement
on another thread, such as an `@Async` method, gets no request tags: the ORM packages read the
request bound to the current thread.

## How the tags reach the ORM packages

The interceptor stores them as a `Map<String, String>` request attribute named
`com.querydoctor.sqlcommenter.request_tags`, and the ORM packages read it through Spring's
`RequestContextHolder`. No package depends on another, and the tags end with the request, so a
pooled thread never carries them into the next one. A statement sent through plain JDBC,
`JdbcTemplate` or any other library gets no comment from these packages.

## Upgrading from com.google.cloud:sqlcommenter-java 2.x

- `SCHibernate` is gone: register `SqlCommenterStatementInspector` from sqlcommenter-hibernate
  instead.
- `com.google.cloud.sqlcommenter.interceptors.SpringSQLCommenterInterceptor` is now
  `com.querydoctor.sqlcommenter.spring.SqlCommenterHandlerInterceptor`, built for jakarta.servlet,
  Spring Framework 6 or later and Java 17 or later.
- `route` is new. OpenCensus is no longer read, and `tracestate` is encoded once instead of twice.

## Versions

Java 17 or later. Tested with Spring Boot 4.1 (Spring Framework 7, Hibernate 7.4) and Spring Boot
3.5 (Spring Framework 6.2, Hibernate 6.6), on JDK 17 and 25, against Postgres 17.

## Tests

The end-to-end tests run sqlcommenter-hibernate and sqlcommenter-mybatis, which are not
published, so install them first:

```shell
(cd ../sqlcommenter-hibernate && mvn install -DskipTests)
(cd ../sqlcommenter-mybatis && mvn install -DskipTests)
mvn test          # Spring Boot 4.x
mvn test -Pboot3  # Spring Boot 3.5
```

The end-to-end tests need a Postgres with `pg_stat_statements` loaded, named in
`SQLCOMMENTER_PG` as `user:password@host:port/db`; without it they are skipped, unless
`SQLCOMMENTER_REQUIRE_PG` is set, as CI sets it, and then they fail.
