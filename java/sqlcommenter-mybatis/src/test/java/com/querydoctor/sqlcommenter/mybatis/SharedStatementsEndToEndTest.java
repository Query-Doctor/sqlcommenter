package com.querydoctor.sqlcommenter.mybatis;

import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.FILE;
import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.callSite;
import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.nextLine;
import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.readTags;
import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.recorded;
import static org.junit.jupiter.api.Assertions.assertEquals;

import java.io.IOException;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.apache.ibatis.datasource.pooled.PooledDataSource;
import org.apache.ibatis.session.ExecutorType;
import org.apache.ibatis.session.SqlSession;
import org.apache.ibatis.session.SqlSessionFactory;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.context.request.RequestContextHolder;

/**
 * One SQL text sent from several call sites, through the places that keep a statement for reuse:
 * a pooled connection, the JDBC driver's server-side prepared statements, and MyBatis's REUSE and
 * BATCH executors.
 */
class SharedStatementsEndToEndTest {
  static final SentSql sent = new SentSql();
  static SqlSessionFactory factory;

  /** One pooled connection, on which the driver prepares every statement on the server. */
  static SqlSessionFactory oneConnection;

  @BeforeAll
  static void start() throws SQLException, IOException {
    PostgresEndToEndTest.requirePostgres();
    PostgresEndToEndTest.createTables();
    factory = PostgresEndToEndTest.newFactory(PostgresEndToEndTest.jdbcUrl());
    PostgresEndToEndTest.record(factory, sent);
    // prepareThreshold=1: pgjdbc prepares a named statement on the server from a text's first
    // execution, cached per connection on the SQL text. It can re-prepare a text under a new name,
    // so the tests compare the texts the server holds, not their names or order.
    oneConnection = PostgresEndToEndTest.newFactory(PostgresEndToEndTest.jdbcUrl() + "&prepareThreshold=1");
    PooledDataSource pool = (PooledDataSource) oneConnection.getConfiguration().getEnvironment().getDataSource();
    pool.setPoolMaximumActiveConnections(1);
    pool.setPoolMaximumIdleConnections(1);
    PostgresEndToEndTest.record(oneConnection, sent);
  }

  @BeforeEach
  void reset() throws SQLException {
    sent.clear();
    try (Connection conn = DriverManager.getConnection(PostgresEndToEndTest.jdbcUrl());
        Statement st = conn.createStatement()) {
      st.execute("SELECT pg_stat_statements_reset()");
    }
  }

  static List<String> callSites(List<String> statements) {
    return statements.stream().map(sql -> callSite(readTags(sql))).toList();
  }

  static List<String> funcNames(List<String> statements) {
    return statements.stream().map(sql -> readTags(sql).get("func_name")).toList();
  }

  /** The statements the server has prepared on {@code session}'s connection, by prefix. */
  static List<String> preparedOnServer(SqlSession session, String prefix) throws SQLException {
    List<String> statements = new ArrayList<>();
    try (Statement st = session.getConnection().createStatement();
        ResultSet rs = st.executeQuery("SELECT statement FROM pg_prepared_statements ORDER BY prepare_time")) {
      while (rs.next()) {
        if (rs.getString(1).startsWith(prefix)) statements.add(rs.getString(1));
      }
    }
    return statements;
  }

  static int backendPid(SqlSession session) throws SQLException {
    try (Statement st = session.getConnection().createStatement();
        ResultSet rs = st.executeQuery("SELECT pg_backend_pid()")) {
      rs.next();
      return rs.getInt(1);
    }
  }

  @Test
  void theSameSqlFromTwoCallSitesSendsEachCallSitesOwnText() throws SQLException {
    int first;
    int second;
    try (SqlSession session = factory.openSession(true)) {
      PurchaseMapper mapper = session.getMapper(PurchaseMapper.class);
      first = nextLine();
      mapper.findCustomer(1L);
      // Another id, or MyBatis would answer from its session cache and send nothing.
      second = nextLine();
      mapper.findCustomer(2L);
    }

    String prefix = "select id, name from sqlc_customer";
    String func = "SharedStatementsEndToEndTest.theSameSqlFromTwoCallSitesSendsEachCallSitesOwnText";
    List<String> texts = sent.startingWith(prefix);
    assertEquals(List.of(FILE_HERE + ":" + first, FILE_HERE + ":" + second), callSites(texts));
    assertEquals(List.of(func, func), funcNames(texts));
    // pg_stat_statements keeps the first text it records for a statement and ignores comments
    // when grouping, so the second call site reaches the driver but not this view (SPEC.md
    // section 3).
    Map<String, String> stored = readTags(recorded(prefix));
    assertEquals(FILE_HERE + ":" + first, callSite(stored));
    assertEquals(func, stored.get("func_name"));
  }

  @Test
  void aPooledConnectionReusedAcrossCallSitesPreparesOneStatementPerCallSite() throws SQLException {
    String prefix = "select id, status, customer_id from sqlc_purchase";
    String func = "SharedStatementsEndToEndTest.aPooledConnectionReusedAcrossCallSitesPreparesOneStatementPerCallSite";
    int first;
    int second;
    int firstPid;
    try (SqlSession session = oneConnection.openSession(true)) {
      firstPid = backendPid(session);
      first = nextLine();
      session.getMapper(PurchaseMapper.class).findById(1L);
    }
    try (SqlSession session = oneConnection.openSession(true)) {
      assertEquals(firstPid, backendPid(session), "the pool handed out another connection");
      second = nextLine();
      session.getMapper(PurchaseMapper.class).findById(1L);

      List<String> prepared = preparedOnServer(session, prefix);
      assertEquals(2, prepared.size(), prepared.toString());
      assertEquals(Set.of(FILE_HERE + ":" + first, FILE_HERE + ":" + second), Set.copyOf(callSites(prepared)));
      assertEquals(List.of(func, func), funcNames(prepared));
    }
    List<String> texts = sent.startingWith(prefix);
    assertEquals(List.of(FILE_HERE + ":" + first, FILE_HERE + ":" + second), callSites(texts));
    assertEquals(List.of(func, func), funcNames(texts));
  }

  @Test
  void oneCallSiteInTwoRoutesPreparesOneStatementPerRoute() throws SQLException {
    String prefix = "select id, name from sqlc_customer";
    List<Integer> lines = new ArrayList<>();
    try (SqlSession session = oneConnection.openSession(true)) {
      for (String route : List.of("/a/{id}", "/b/{id}", "/a/{id}")) {
        RequestContextHolder.setRequestAttributes(
            new RequestTagsTest.FakeRequestAttributes(Map.of(RequestTagsTest.ATTRIBUTE, Map.of("route", route))));
        try {
          lines.add(findCustomer(session, 1L));
        } finally {
          RequestContextHolder.resetRequestAttributes();
        }
        session.clearCache();
      }

      List<String> prepared = preparedOnServer(session, prefix);
      assertEquals(
          List.of("/a/{id}", "/b/{id}"), prepared.stream().map(sql -> readTags(sql).get("route")).sorted().toList());
      for (String sql : prepared) {
        assertEquals(FILE_HERE + ":" + lines.get(0), callSite(readTags(sql)));
        assertEquals("SharedStatementsEndToEndTest.findCustomer", readTags(sql).get("func_name"));
      }
    }
    List<String> texts = sent.startingWith(prefix);
    assertEquals(List.of("/a/{id}", "/b/{id}", "/a/{id}"), texts.stream().map(sql -> readTags(sql).get("route")).toList());
    assertEquals(Collections.nCopies(3, FILE_HERE + ":" + lines.get(0)), callSites(texts));
    assertEquals(Collections.nCopies(3, "SharedStatementsEndToEndTest.findCustomer"), funcNames(texts));
  }

  static int findCustomer(SqlSession session, long id) {
    int line = nextLine();
    session.getMapper(PurchaseMapper.class).findCustomer(id);
    return line;
  }

  /**
   * Limit, in the README: {@code ExecutorType.BATCH} adds a run of identical statements to one
   * JDBC statement, prepared, and so tagged, by the first call site.
   */
  @Test
  void aBatchOfOneSqlFromTwoCallSitesKeepsTheFirstCallSite() throws SQLException {
    try (SqlSession session = factory.openSession(ExecutorType.BATCH, false)) {
      PurchaseMapper mapper = session.getMapper(PurchaseMapper.class);
      int first = nextLine();
      mapper.insertPurchase(101L, "batched");
      mapper.insertPurchase(102L, "batched");
      session.commit();

      String prefix = "insert into sqlc_purchase";
      String func = "SharedStatementsEndToEndTest.aBatchOfOneSqlFromTwoCallSitesKeepsTheFirstCallSite";
      List<String> texts = sent.startingWith(prefix);
      assertEquals(List.of(FILE_HERE + ":" + first), callSites(texts));
      assertEquals(List.of(func), funcNames(texts));
      Map<String, String> stored = readTags(recorded(prefix));
      assertEquals(FILE_HERE + ":" + first, callSite(stored));
      assertEquals(func, stored.get("func_name"));
    } finally {
      PostgresEndToEndTest.deletePurchasesAbove(1L);
    }
  }

  static final String FILE_HERE = FILE.replace("PostgresEndToEndTest", "SharedStatementsEndToEndTest");
}
