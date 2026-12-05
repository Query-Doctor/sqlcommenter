package com.querydoctor.sqlcommenter.spring;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.Statement;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import javax.sql.DataSource;
import org.springframework.beans.factory.config.BeanPostProcessor;

/**
 * Every SQL string the JDBC driver is handed, in order.
 *
 * <p>It wraps the app's data source, under Hibernate and MyBatis, so it sees the SQL with the
 * comment both packages add: what the driver sends, where pg_stat_statements keeps only the first
 * text of each statement.
 */
final class SentSql implements BeanPostProcessor {
  private static final Set<String> TAKES_SQL =
      Set.of(
          "prepareStatement", "prepareCall", "execute", "executeQuery", "executeUpdate",
          "executeLargeUpdate", "addBatch");

  private final List<String> sent = new CopyOnWriteArrayList<>();

  @Override
  public Object postProcessAfterInitialization(Object bean, String beanName) {
    return bean instanceof DataSource dataSource ? proxy(DataSource.class, dataSource) : bean;
  }

  void clear() {
    sent.clear();
  }

  /** The SQL sent so far that starts with {@code prefix}, in order. */
  List<String> startingWith(String prefix) {
    return sent.stream().filter(sql -> sql.startsWith(prefix)).toList();
  }

  @SuppressWarnings("unchecked")
  private <T> T proxy(Class<T> type, Object target) {
    return (T)
        Proxy.newProxyInstance(
            SentSql.class.getClassLoader(),
            new Class<?>[] {type},
            (proxy, method, args) -> {
              if (TAKES_SQL.contains(method.getName())
                  && args != null
                  && args.length > 0
                  && args[0] instanceof String sql) {
                sent.add(sql);
              }
              Object result;
              try {
                result = method.invoke(target, args);
              } catch (InvocationTargetException e) {
                throw e.getCause();
              }
              if (result instanceof Connection connection && type == DataSource.class) {
                return proxy(Connection.class, connection);
              }
              if (result instanceof Statement statement
                  && method.getName().equals("createStatement")) {
                return proxy(Statement.class, statement);
              }
              return result;
            });
  }
}
