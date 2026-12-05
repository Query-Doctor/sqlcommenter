package com.querydoctor.sqlcommenter.hibernate;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.hibernate.engine.jdbc.connections.spi.ConnectionProvider;
import org.hibernate.service.UnknownUnwrapTypeException;

/**
 * Hands Hibernate JDBC connections and records every SQL text it prepares on them: what the driver
 * is given, which pg_stat_statements cannot show once two call sites share a statement.
 */
final class RecordingConnections implements ConnectionProvider {
  /** One prepared SQL text, the thread that prepared it and the physical connection it went to. */
  record Sent(String thread, Connection connection, String sql) {}

  private final String url;
  private final Connection shared;
  final List<Sent> sent = Collections.synchronizedList(new ArrayList<>());

  private RecordingConnections(String url, Connection shared) {
    this.url = url;
    this.shared = shared;
  }

  /** Every session gets the same physical connection, as a pool of one would hand it out. */
  static RecordingConnections one(String url) throws SQLException {
    return new RecordingConnections(url, DriverManager.getConnection(url));
  }

  /** Every session opens its own physical connection. */
  static RecordingConnections each(String url) {
    return new RecordingConnections(url, null);
  }

  /** The one physical connection, for reading its server-side state. */
  Connection physical() {
    return shared;
  }

  /** The texts sent that mention {@code table}, in order. */
  List<Sent> sentTo(String table) {
    synchronized (sent) {
      return sent.stream().filter(s -> s.sql().contains(" " + table + " ")).toList();
    }
  }

  @Override
  public Connection getConnection() throws SQLException {
    Connection physical = shared != null ? shared : DriverManager.getConnection(url);
    return (Connection)
        Proxy.newProxyInstance(
            getClass().getClassLoader(),
            new Class<?>[] {Connection.class},
            (proxy, method, args) -> {
              if (method.getName().equals("close") && shared != null) return null;
              if (method.getName().startsWith("prepare") && args != null && args[0] instanceof String sql) {
                sent.add(new Sent(Thread.currentThread().getName(), physical, sql));
              }
              try {
                return method.invoke(physical, args);
              } catch (InvocationTargetException e) {
                throw e.getCause();
              }
            });
  }

  @Override
  public void closeConnection(Connection connection) throws SQLException {
    connection.close();
  }

  @Override
  public boolean supportsAggressiveRelease() {
    return false;
  }

  @Override
  public boolean isUnwrappableAs(Class<?> type) {
    return false;
  }

  @Override
  public <T> T unwrap(Class<T> type) {
    throw new UnknownUnwrapTypeException(type);
  }
}
