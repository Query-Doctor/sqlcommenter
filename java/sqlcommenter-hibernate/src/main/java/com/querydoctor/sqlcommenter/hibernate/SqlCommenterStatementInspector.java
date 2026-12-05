package com.querydoctor.sqlcommenter.hibernate;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.hibernate.resource.jdbc.spi.StatementInspector;

/**
 * Tags every statement Hibernate sends with the code that issued it.
 *
 * <p>Register it with {@code hibernate.session_factory.statement_inspector}; in Spring Boot,
 * {@code spring.jpa.properties.hibernate.session_factory.statement_inspector}. Each statement gets
 * a SQLCommenter comment such as {@code
 * /*db_driver='hibernate',file='orders%2Fsrc%2Fmain%2Fjava%2Fcom%2Facme%2FOrderService.java%3A42',func_name='OrderService.list'*\/}.
 *
 * <p>Inside a Spring MVC request that sqlcommenter-spring's interceptor saw, the comment also
 * carries that request's tags, such as {@code route} and {@code controller}.
 */
public class SqlCommenterStatementInspector implements StatementInspector {
  private static final Set<String> OWN_KEYS = Set.of("db_driver", "file", "func_name");

  @Override
  public String inspect(String sql) {
    if (sql == null || Comments.alreadyHasTrailingComment(sql)) return sql;
    List<Map.Entry<String, String>> tags = new ArrayList<>(8);
    tags.add(Map.entry("db_driver", "hibernate"));
    RequestTags.current()
        .forEach(
            (key, value) -> {
              if (!OWN_KEYS.contains(key)) tags.add(Map.entry(key, value));
            });
    DeferredWrites.current()
        .or(CallerFinder::find)
        .ifPresent(
            caller -> {
              if (caller.file() != null) tags.add(Map.entry("file", caller.file()));
              tags.add(Map.entry("func_name", caller.funcName()));
            });
    return Comments.append(sql, Comments.serialize(tags));
  }
}
