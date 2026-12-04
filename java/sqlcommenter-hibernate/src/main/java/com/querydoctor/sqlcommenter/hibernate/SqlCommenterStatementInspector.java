package com.querydoctor.sqlcommenter.hibernate;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.hibernate.resource.jdbc.spi.StatementInspector;

/**
 * Tags every statement Hibernate sends with the code that issued it.
 *
 * <p>Register it with {@code hibernate.session_factory.statement_inspector}; in Spring Boot,
 * {@code spring.jpa.properties.hibernate.session_factory.statement_inspector}. Each statement gets
 * a SQLCommenter comment such as {@code
 * /*db_driver='hibernate',file='com%2Facme%2FOrderService.java%3A42',func_name='OrderService.list'*\/}.
 */
public class SqlCommenterStatementInspector implements StatementInspector {
  @Override
  public String inspect(String sql) {
    if (sql == null || Comments.alreadyHasTrailingComment(sql)) return sql;
    List<Map.Entry<String, String>> tags = new ArrayList<>(3);
    tags.add(Map.entry("db_driver", "hibernate"));
    CallerFinder.find()
        .ifPresent(
            caller -> {
              tags.add(Map.entry("file", caller.file()));
              tags.add(Map.entry("func_name", caller.funcName()));
            });
    return Comments.append(sql, Comments.serialize(tags));
  }
}
