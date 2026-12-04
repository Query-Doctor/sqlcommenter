package com.querydoctor.sqlcommenter.mybatis;

import java.sql.Connection;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.apache.ibatis.executor.statement.StatementHandler;
import org.apache.ibatis.plugin.Interceptor;
import org.apache.ibatis.plugin.Intercepts;
import org.apache.ibatis.plugin.Invocation;
import org.apache.ibatis.plugin.Signature;

/**
 * Tags every statement MyBatis sends with the code that issued it.
 *
 * <p>Register it as a plugin in mybatis-config.xml, or, with mybatis-spring-boot-starter, declare
 * it as a bean. Each statement gets a SQLCommenter comment such as {@code
 * /*db_driver='mybatis',file='com%2Facme%2FOrderService.java%3A42',func_name='OrderService.list'*\/}.
 *
 * <p>Inside a Spring MVC request that sqlcommenter-spring's interceptor saw, the comment also
 * carries that request's tags, such as {@code route} and {@code controller}.
 *
 * <p>The comment is added where the statement handler prepares the JDBC statement, by handing it a
 * connection that appends the comment. {@code BoundSql} is left alone: its SQL is a final field,
 * and MyBatis keys its local cache, statement reuse and batching on that text.
 */
@Intercepts(
    @Signature(
        type = StatementHandler.class,
        method = "prepare",
        args = {Connection.class, Integer.class}))
public class SqlCommenterInterceptor implements Interceptor {
  private static final Set<String> OWN_KEYS = Set.of("db_driver", "file", "func_name");

  @Override
  public Object intercept(Invocation invocation) throws Throwable {
    Object[] args = invocation.getArgs();
    if (args[0] instanceof Connection connection) {
      args[0] = TaggingConnection.wrap(connection, comment());
    }
    return invocation.proceed();
  }

  private static String comment() {
    List<Map.Entry<String, String>> tags = new ArrayList<>(8);
    tags.add(Map.entry("db_driver", "mybatis"));
    RequestTags.current()
        .forEach(
            (key, value) -> {
              if (!OWN_KEYS.contains(key)) tags.add(Map.entry(key, value));
            });
    CallerFinder.find()
        .ifPresent(
            caller -> {
              if (caller.file() != null) tags.add(Map.entry("file", caller.file()));
              tags.add(Map.entry("func_name", caller.funcName()));
            });
    return Comments.serialize(tags);
  }
}
