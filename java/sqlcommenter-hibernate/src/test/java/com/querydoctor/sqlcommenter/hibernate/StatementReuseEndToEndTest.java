package com.querydoctor.sqlcommenter.hibernate;

import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.callSite;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.line;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.readTags;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.recorded;
import static org.junit.jupiter.api.Assertions.assertEquals;

import com.querydoctor.sqlcommenter.hibernate.EndToEnd.Customer;
import com.querydoctor.sqlcommenter.hibernate.RecordingConnections.Sent;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.web.context.request.RequestContextHolder;

/**
 * Statement texts when call sites share SQL, a pooled connection, the driver's prepared-statement
 * cache or a request. What the driver is given is read from {@link RecordingConnections}, since
 * pg_stat_statements keeps one text per statement.
 */
@EnabledIfEnvironmentVariable(named = "SQLCOMMENTER_PG", matches = ".+")
class StatementReuseEndToEndTest {
  static final String FILE = EndToEnd.testFile(StatementReuseEndToEndTest.class);

  // pgjdbc prepares a statement on the server from its first execution, and caches it by SQL text.
  static String serverPreparedUrl() {
    return EndToEnd.jdbcUrl() + "&prepareThreshold=1";
  }

  RecordingConnections connections;
  EntityManagerFactory factory;

  void start(RecordingConnections connections) {
    this.connections = connections;
    factory = EndToEnd.factory(Map.of("hibernate.connection.provider_class", connections));
    connections.sent.clear();
  }

  @BeforeEach
  void resetStatements() throws SQLException {
    EndToEnd.resetStatements();
  }

  @AfterEach
  void stop() throws SQLException {
    RequestContextHolder.resetRequestAttributes();
    if (factory != null) factory.close();
    if (connections != null && connections.physical() != null) connections.physical().close();
  }

  static int findLine;

  static void findCustomer(EntityManagerFactory factory) {
    EntityManager em = factory.createEntityManager();
    findLine = line() + 1;
    em.find(Customer.class, 1L);
    em.close();
  }

  static String fileOf(String sql) {
    return callSite(readTags(sql));
  }

  static void inRequest(String route) {
    RequestContextHolder.setRequestAttributes(
        new RequestTagsTest.FakeRequestAttributes(
            Map.of(RequestTagsTest.ATTRIBUTE, Map.of("route", route, "method", "GET"))));
  }

  /** The statements prepared on the server for this connection that read {@code table}. */
  static List<String> serverPrepared(Connection connection, String table) throws SQLException {
    List<String> texts = new ArrayList<>();
    try (Statement st = connection.createStatement();
        ResultSet rs =
            st.executeQuery(
                "SELECT statement FROM pg_prepared_statements WHERE statement LIKE 'select %from " + table + " %'"
                    + " ORDER BY prepare_time")) {
      while (rs.next()) texts.add(rs.getString(1));
    }
    return texts;
  }

  @Test
  void theSameSqlFromTwoCallSitesSendsEachCallSitesOwnText() throws SQLException {
    start(RecordingConnections.each(EndToEnd.jdbcUrl()));
    EntityManager first = factory.createEntityManager();
    int firstLine = line() + 1;
    first.find(Customer.class, 1L);
    first.close();
    EntityManager second = factory.createEntityManager();
    int secondLine = line() + 1;
    second.find(Customer.class, 1L);
    second.close();

    List<Sent> sent = connections.sentTo("sqlc_customer");
    assertEquals(2, sent.size(), sent.toString());
    assertEquals(FILE + ":" + firstLine, fileOf(sent.get(0).sql()));
    assertEquals(FILE + ":" + secondLine, fileOf(sent.get(1).sql()));

    // pg_stat_statements groups statements by a queryid that ignores the comment, and keeps the
    // first text it saw: the second call site reached Postgres with its own tags, but is counted
    // under the first one's text.
    assertEquals(FILE + ":" + firstLine, fileOf(recorded("sqlc_customer")));
    try (Connection conn = DriverManager.getConnection(EndToEnd.jdbcUrl());
        Statement st = conn.createStatement();
        ResultSet rs =
            st.executeQuery("SELECT calls FROM pg_stat_statements WHERE query ILIKE 'select%from sqlc_customer %'")) {
      rs.next();
      assertEquals(2, rs.getLong(1));
    }
  }

  @Test
  void oneConnectionReusedAcrossCallSitesKeepsEachCallSitesTags() throws SQLException {
    start(RecordingConnections.one(serverPreparedUrl()));
    List<Integer> lines = new ArrayList<>();
    for (int i = 0; i < 2; i++) {
      EntityManager first = factory.createEntityManager();
      lines.add(line() + 1);
      first.find(Customer.class, 1L);
      first.close();
      EntityManager second = factory.createEntityManager();
      lines.add(line() + 1);
      second.find(Customer.class, 1L);
      second.close();
    }

    List<Sent> sent = connections.sentTo("sqlc_customer");
    assertEquals(4, sent.size(), sent.toString());
    for (int i = 0; i < 4; i++) {
      assertEquals(connections.physical(), sent.get(i).connection());
      assertEquals(FILE + ":" + lines.get(i), fileOf(sent.get(i).sql()));
    }
    // The driver's cache, keyed by the full text, holds one server statement per call site, and the
    // repeat from each call site reused its own.
    List<String> prepared = serverPrepared(connections.physical(), "sqlc_customer");
    assertEquals(
        List.of(FILE + ":" + lines.get(0), FILE + ":" + lines.get(1)),
        prepared.stream().map(StatementReuseEndToEndTest::fileOf).toList(),
        prepared.toString());
  }

  @Test
  void oneCallSiteInTwoRoutesSendsEachRoute() throws SQLException {
    start(RecordingConnections.one(serverPreparedUrl()));
    List<String> routes = List.of("/customers/{id}", "/orders/{id}");
    for (String route : routes) {
      inRequest(route);
      findCustomer(factory);
    }

    List<Sent> sent = connections.sentTo("sqlc_customer");
    assertEquals(2, sent.size(), sent.toString());
    for (int i = 0; i < 2; i++) {
      Map<String, String> tags = readTags(sent.get(i).sql());
      assertEquals(routes.get(i), tags.get("route"));
      assertEquals("GET", tags.get("method"));
      assertEquals(FILE + ":" + findLine, callSite(tags));
      assertEquals("StatementReuseEndToEndTest.findCustomer", tags.get("func_name"));
    }
    // Each route has its own server statement, so the driver's cache never hands one route's text to
    // the other.
    List<String> prepared = serverPrepared(connections.physical(), "sqlc_customer");
    assertEquals(routes, prepared.stream().map(text -> readTags(text).get("route")).toList(), prepared.toString());
  }

  @Test
  void aStatementOutsideARequestHasNoRequestTags() throws SQLException {
    start(RecordingConnections.each(EndToEnd.jdbcUrl()));
    findCustomer(factory);

    assertEquals(Set.of("db_driver", "file", "func_name"), readTags(recorded("sqlc_customer")).keySet());
  }

  @Test
  void twoConcurrentRequestsKeepTheirOwnRoutes() throws Exception {
    start(RecordingConnections.each(EndToEnd.jdbcUrl()));
    Map<String, String> routeOfThread = Map.of("request-a", "/customers/{id}", "request-b", "/orders/{id}");
    CyclicBarrier together = new CyclicBarrier(2);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      List<Future<?>> requests = new ArrayList<>();
      for (Map.Entry<String, String> request : routeOfThread.entrySet()) {
        requests.add(
            pool.submit(() -> {
              Thread.currentThread().setName(request.getKey());
              inRequest(request.getValue());
              try {
                for (int i = 0; i < 20; i++) {
                  together.await();
                  findCustomer(factory);
                }
              } finally {
                RequestContextHolder.resetRequestAttributes();
              }
              return null;
            }));
      }
      for (Future<?> request : requests) request.get();
    } finally {
      pool.shutdown();
    }

    List<Sent> sent = connections.sentTo("sqlc_customer");
    assertEquals(40, sent.size());
    for (Sent statement : sent) {
      assertEquals(routeOfThread.get(statement.thread()), readTags(statement.sql()).get("route"), statement.toString());
    }
  }
}
