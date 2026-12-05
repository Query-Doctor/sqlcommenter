package com.querydoctor.sqlcommenter.mybatis;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.Statement;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import javax.sql.DataSource;

/**
 * Every SQL string the JDBC driver is handed, with the thread that handed it over.
 *
 * <p>It wraps the data source under MyBatis, so it sees the SQL after the interceptor's comment
 * is added: what the driver sends, where pg_stat_statements keeps only the first text of each
 * statement.
 */
final class SentSql {
  record Sent(String thread, String sql) {}

  private static final Set<String> TAKES_SQL =
      Set.of(
          "prepareStatement", "prepareCall", "execute", "executeQuery", "executeUpdate",
          "executeLargeUpdate", "addBatch");

  private final List<Sent> sent = new CopyOnWriteArrayList<>();

  DataSource wrap(DataSource dataSource) {
    return proxy(DataSource.class, dataSource);
  }

  void clear() {
    sent.clear();
  }

  /** The SQL sent so far that starts with {@code prefix}, in order. */
  List<String> startingWith(String prefix) {
    return sent.stream().map(Sent::sql).filter(sql -> sql.startsWith(prefix)).toList();
  }

  /** The SQL {@code thread} sent so far that starts with {@code prefix}, in order. */
  List<String> startingWith(String prefix, String thread) {
    return sent.stream()
        .filter(s -> s.thread().equals(thread) && s.sql().startsWith(prefix))
        .map(Sent::sql)
        .toList();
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
                sent.add(new Sent(Thread.currentThread().getName(), sql));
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
