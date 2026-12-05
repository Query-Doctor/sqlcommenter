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
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.apache.ibatis.session.SqlSession;
import org.apache.ibatis.session.SqlSessionFactory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.context.request.RequestContextHolder;

/**
 * Request keys on Postgres. The requests are the request attributes sqlcommenter-spring leaves
 * for each Spring MVC request, bound to the thread the way Spring binds them; sqlcommenter-spring's
 * own tests run them through a real server.
 */
class RequestKeysEndToEndTest {
  static final String FILE_HERE = FILE.replace("PostgresEndToEndTest", "RequestKeysEndToEndTest");
  static final String PREFIX = "select id, name from sqlc_customer";
  static final SentSql sent = new SentSql();
  static SqlSessionFactory factory;

  @BeforeAll
  static void start() throws SQLException, IOException {
    PostgresEndToEndTest.requirePostgres();
    PostgresEndToEndTest.createTables();
    factory = PostgresEndToEndTest.newFactory(PostgresEndToEndTest.jdbcUrl());
    PostgresEndToEndTest.record(factory, sent);
  }

  @BeforeEach
  void reset() throws SQLException {
    sent.clear();
    try (Connection conn = DriverManager.getConnection(PostgresEndToEndTest.jdbcUrl());
        Statement st = conn.createStatement()) {
      st.execute("SELECT pg_stat_statements_reset()");
    }
  }

  @AfterEach
  void leaveTheRequest() {
    RequestContextHolder.resetRequestAttributes();
  }

  static void enterRequest(String route, String method) {
    RequestContextHolder.setRequestAttributes(
        new RequestTagsTest.FakeRequestAttributes(
            Map.of(RequestTagsTest.ATTRIBUTE, Map.of("route", route, "method", method))));
  }

  /** The one call site every route in these tests goes through; returns its line. */
  static int findCustomer() {
    try (SqlSession session = factory.openSession(true)) {
      int line = nextLine();
      session.getMapper(PurchaseMapper.class).findCustomer(1L);
      return line;
    }
  }

  @Test
  void twoRoutesThroughOneCallSiteEachSendTheirOwnRoute() throws SQLException {
    enterRequest("/customers/{id}", "GET");
    int line = findCustomer();
    enterRequest("/orders/{id}/customer", "POST");
    assertEquals(line, findCustomer());

    List<Map<String, String>> tags = sent.startingWith(PREFIX).stream().map(PostgresEndToEndTest::readTags).toList();
    assertEquals(List.of("/customers/{id}", "/orders/{id}/customer"), tags.stream().map(t -> t.get("route")).toList());
    assertEquals(List.of("GET", "POST"), tags.stream().map(t -> t.get("method")).toList());
    for (Map<String, String> t : tags) {
      assertEquals(FILE_HERE + ":" + line, callSite(t));
      assertEquals("RequestKeysEndToEndTest.findCustomer", t.get("func_name"));
    }
    // pg_stat_statements groups both under one entry and keeps the first route's text (SPEC.md
    // section 3).
    assertEquals("/customers/{id}", readTags(recorded(PREFIX)).get("route"));
  }

  @Test
  void aStatementOutsideARequestSendsNoRequestKeys() throws SQLException {
    int line = findCustomer();

    Map<String, String> tags = readTags(recorded(PREFIX));
    assertEquals(Set.of("db_driver", "file", "func_name"), tags.keySet());
    assertEquals(FILE_HERE + ":" + line, callSite(tags));
    assertEquals("RequestKeysEndToEndTest.findCustomer", tags.get("func_name"));
  }

  /**
   * Spring binds a request to the thread serving it, and does not pass it to a thread the app
   * starts. A statement there gets no route, rather than the route of the request that started it.
   */
  @Test
  void aThreadStartedInARequestSendsNoRoute() throws Exception {
    enterRequest("/customers/{id}", "GET");
    ExecutorService executor = Executors.newSingleThreadExecutor();
    int line;
    try {
      line = executor.submit(RequestKeysEndToEndTest::findCustomer).get();
    } finally {
      executor.shutdown();
    }

    Map<String, String> tags = readTags(recorded(PREFIX));
    assertEquals(Set.of("db_driver", "file", "func_name"), tags.keySet());
    assertEquals(FILE_HERE + ":" + line, callSite(tags));
    assertEquals("RequestKeysEndToEndTest.findCustomer", tags.get("func_name"));
  }

  /**
   * Two requests on two routes, each on its own thread, send the same statement at the same
   * moment, many times over. Each statement must carry its own request's route.
   */
  @Test
  void concurrentRequestsOnTwoRoutesDoNotLeakTheirRoutes() throws Exception {
    int rounds = 50;
    CyclicBarrier together = new CyclicBarrier(2);
    List<String> routes = List.of("/customers/{id}", "/orders/{id}/customer");
    ExecutorService executor = Executors.newFixedThreadPool(2);
    try {
      List<Callable<String>> requests = new ArrayList<>();
      int[] line = new int[1];
      for (String route : routes) {
        requests.add(
            () -> {
              enterRequest(route, "GET");
              try {
                for (int i = 0; i < rounds; i++) {
                  together.await(10, TimeUnit.SECONDS);
                  line[0] = findCustomer();
                }
              } finally {
                RequestContextHolder.resetRequestAttributes();
              }
              return Thread.currentThread().getName();
            });
      }
      List<String> threads = new ArrayList<>();
      for (Future<String> request : executor.invokeAll(requests)) threads.add(request.get());

      for (int i = 0; i < routes.size(); i++) {
        List<Map<String, String>> tags =
            sent.startingWith(PREFIX, threads.get(i)).stream().map(PostgresEndToEndTest::readTags).toList();
        assertEquals(rounds, tags.size());
        for (Map<String, String> t : tags) {
          assertEquals(routes.get(i), t.get("route"));
          assertEquals(FILE_HERE + ":" + line[0], callSite(t));
          assertEquals("RequestKeysEndToEndTest.findCustomer", t.get("func_name"));
        }
      }
    } finally {
      executor.shutdown();
    }
  }
}
