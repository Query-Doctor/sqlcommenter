package com.querydoctor.sqlcommenter.mybatis;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import org.apache.ibatis.executor.statement.StatementHandler;
import org.junit.jupiter.api.Test;

class SqlCommenterInterceptorTest {
  static final String FILE =
      Comments.encodeUriComponent(
          SourcePathsTest.moduleFile(
                  "src/test/java/com/querydoctor/sqlcommenter/mybatis/SqlCommenterInterceptorTest.java")
              + ":");

  /** The SQL strings that reached the connection, through any JDBC call that takes one. */
  final List<String> sent = new ArrayList<>();

  /** A connection that records SQL; its statements record what they execute. */
  final Connection connection =
      (Connection)
          Proxy.newProxyInstance(
              getClass().getClassLoader(),
              new Class<?>[] {Connection.class},
              (proxy, method, args) -> {
                if (method.getName().equals("createStatement")) {
                  return Proxy.newProxyInstance(
                      getClass().getClassLoader(),
                      new Class<?>[] {Statement.class},
                      (p, m, a) -> {
                        if (a != null && a.length > 0 && a[0] instanceof String sql) sent.add(sql);
                        Class<?> type = m.getReturnType();
                        if (type == boolean.class) return false;
                        if (type == int.class) return 0;
                        if (type == long.class) return 0L;
                        return null;
                      });
                }
                if (args != null && args.length > 0 && args[0] instanceof String sql) sent.add(sql);
                return null;
              });

  /** A statement handler whose prepare runs {@code prepare} against the connection it is given. */
  static StatementHandler handler(JdbcCall prepare) {
    StatementHandler handler =
        (StatementHandler)
            Proxy.newProxyInstance(
                SqlCommenterInterceptorTest.class.getClassLoader(),
                new Class<?>[] {StatementHandler.class},
                (proxy, method, args) -> {
                  if (method.getName().equals("prepare")) prepare.run((Connection) args[0]);
                  return null;
                });
    return (StatementHandler) new SqlCommenterInterceptor().plugin(handler);
  }

  interface JdbcCall {
    void run(Connection connection) throws SQLException;
  }

  static int nextLine() {
    return StackWalker.getInstance().walk(s -> s.skip(1).findFirst()).orElseThrow().getLineNumber() + 1;
  }

  @Test
  void tagsWhatTheHandlerPreparesWithTheCodeThatRanIt() throws SQLException {
    StatementHandler handler = handler(conn -> conn.prepareStatement("select 1;"));
    int line = nextLine();
    handler.prepare(connection, null);
    assertEquals(
        List.of(
            "select 1/*db_driver='mybatis',file='"
                + FILE
                + line
                + "',func_name='SqlCommenterInterceptorTest.tagsWhatTheHandlerPreparesWithTheCodeThatRanIt'*/;"),
        sent);
  }

  @Test
  void tagsEveryJdbcCallThatTakesSql() throws SQLException {
    StatementHandler handler =
        handler(
            conn -> {
              conn.prepareStatement("select 1", Statement.RETURN_GENERATED_KEYS);
              conn.prepareStatement("select 2", new String[] {"id"});
              conn.prepareStatement("select 3", 1003, 1007);
              conn.prepareCall("call p()");
              Statement statement = conn.createStatement();
              statement.executeQuery("select 4");
              statement.execute("select 5");
              statement.executeUpdate("update t set a = 1");
              statement.addBatch("insert into t values (1)");
            });
    int line = nextLine();
    handler.prepare(connection, null);
    String tag =
        "/*db_driver='mybatis',file='" + FILE + line + "',func_name='SqlCommenterInterceptorTest.tagsEveryJdbcCallThatTakesSql'*/";
    assertEquals(
        List.of(
            "select 1" + tag,
            "select 2" + tag,
            "select 3" + tag,
            "call p()" + tag,
            "select 4" + tag,
            "select 5" + tag,
            "update t set a = 1" + tag,
            "insert into t values (1)" + tag),
        sent);
  }

  @Test
  void leavesAStatementThatAlreadyEndsInACommentAlone() throws SQLException {
    handler(conn -> conn.prepareStatement("select 1 /*app='x'*/")).prepare(connection, null);
    assertEquals(List.of("select 1 /*app='x'*/"), sent);
  }
}
