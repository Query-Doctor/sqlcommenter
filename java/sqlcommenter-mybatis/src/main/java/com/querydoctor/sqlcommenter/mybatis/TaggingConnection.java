package com.querydoctor.sqlcommenter.mybatis;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.Statement;
import java.util.Set;

/**
 * A connection that appends one comment to every SQL string it is given: the first argument of
 * {@code prepareStatement} and {@code prepareCall}, and of the execute and addBatch calls on the
 * statements {@code createStatement} returns.
 */
final class TaggingConnection implements InvocationHandler {
  private static final Set<String> TAKES_SQL_ON_CONNECTION = Set.of("prepareStatement", "prepareCall");
  private static final Set<String> TAKES_SQL_ON_STATEMENT =
      Set.of("execute", "executeQuery", "executeUpdate", "executeLargeUpdate", "addBatch");

  private final Object target;
  private final String comment;
  private final Set<String> takesSql;

  private TaggingConnection(Object target, String comment, Set<String> takesSql) {
    this.target = target;
    this.comment = comment;
    this.takesSql = takesSql;
  }

  static Connection wrap(Connection connection, String comment) {
    return (Connection)
        Proxy.newProxyInstance(
            TaggingConnection.class.getClassLoader(),
            new Class<?>[] {Connection.class},
            new TaggingConnection(connection, comment, TAKES_SQL_ON_CONNECTION));
  }

  private Statement wrap(Statement statement) {
    return (Statement)
        Proxy.newProxyInstance(
            TaggingConnection.class.getClassLoader(),
            new Class<?>[] {Statement.class},
            new TaggingConnection(statement, comment, TAKES_SQL_ON_STATEMENT));
  }

  @Override
  public Object invoke(Object proxy, Method method, Object[] args) throws Throwable {
    if (takesSql.contains(method.getName())
        && args != null
        && args.length > 0
        && args[0] instanceof String sql
        && !Comments.alreadyHasTrailingComment(sql)) {
      args[0] = Comments.append(sql, comment);
    }
    Object result;
    try {
      result = method.invoke(target, args);
    } catch (InvocationTargetException e) {
      throw e.getCause();
    }
    if (method.getName().equals("createStatement") && result instanceof Statement statement) {
      return wrap(statement);
    }
    return result;
  }
}
