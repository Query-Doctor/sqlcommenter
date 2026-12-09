package com.querydoctor.sqlcommenter.spring;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.querydoctor.sqlcommenter.spring.app.CustomerNameMapper;
import com.querydoctor.sqlcommenter.spring.app.CustomerRepository;
import com.querydoctor.sqlcommenter.spring.app.CustomerService;
import com.querydoctor.sqlcommenter.spring.app.ShopApp;
import java.io.IOException;
import java.net.URI;
import java.net.URLDecoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;

/**
 * End to end: a Spring Boot app on a random port, Spring Data JPA, sqlcommenter-hibernate and this
 * package's interceptor. The comment Postgres stores carries both the request's route and the
 * line that issued the query.
 *
 * <p>This package sends no SQL, so the cases that depend on how a statement is sent or reused
 * (shared SQL, statement caches, pools, comment placement) are tested in the ORM packages.
 *
 * <p>Needs a Postgres with pg_stat_statements loaded, named in SQLCOMMENTER_PG as {@code
 * user:password@host:port/db}; without it these tests are skipped, unless SQLCOMMENTER_REQUIRE_PG
 * is set, as CI sets it, and then they fail.
 */
class SpringBootEndToEndTest {
  static final String CONTROLLER = "src/test/java/com/querydoctor/sqlcommenter/spring/app/ShopController.java";

  static final String KEYS_CONTROLLER =
      "src/test/java/com/querydoctor/sqlcommenter/spring/app/RequestKeysController.java";
  static final String SERVICE = "src/test/java/com/querydoctor/sqlcommenter/spring/app/CustomerService.java";
  static final String TEST = "src/test/java/com/querydoctor/sqlcommenter/spring/SpringBootEndToEndTest.java";

  /** The start of the statement each ORM sends to read a customer. */
  static final String HIBERNATE = "select c1_0.id,c1_0.name from sqlc_spring_customer";

  static final String MYBATIS = "select name from sqlc_spring_customer";

  /** The statements SessionLookupFilter sends on every request, before a controller is picked. */
  static final List<String> SESSION_LOOKUPS =
      List.of("select count(*) as jpa_sessions", "select count(*) as mybatis_sessions");

  static final SentSql sent = new SentSql();
  static ConfigurableApplicationContext app;
  static String baseUrl;

  /** Skips this class without a database, or fails it when CI requires one. */
  static void requirePostgres() {
    String pg = System.getenv("SQLCOMMENTER_PG");
    if (pg != null && !pg.isEmpty()) return;
    if (System.getenv("SQLCOMMENTER_REQUIRE_PG") != null) {
      fail("SQLCOMMENTER_REQUIRE_PG is set but SQLCOMMENTER_PG names no database");
    }
    assumeTrue(false, "SQLCOMMENTER_PG is not set");
  }

  static String jdbcUrl() {
    Matcher m = Pattern.compile("(.+):(.+)@(.+)").matcher(System.getenv("SQLCOMMENTER_PG"));
    assertTrue(m.matches());
    return "jdbc:postgresql://" + m.group(3) + "?user=" + m.group(1) + "&password=" + m.group(2);
  }

  @BeforeAll
  static void start() throws SQLException {
    requirePostgres();
    app =
        new SpringApplicationBuilder(ShopApp.class)
            .initializers(context -> context.getBeanFactory().addBeanPostProcessor(sent))
            .properties(
                "server.port=0",
                "spring.datasource.url=" + jdbcUrl(),
                "spring.jpa.hibernate.ddl-auto=create-drop",
                "spring.jpa.properties.hibernate.session_factory.statement_inspector="
                    + "com.querydoctor.sqlcommenter.hibernate.SqlCommenterStatementInspector")
            .run();
    baseUrl = "http://127.0.0.1:" + app.getEnvironment().getProperty("local.server.port");
    execute(
        "INSERT INTO sqlc_spring_customer (id, name) VALUES (1, 'a')",
        "INSERT INTO sqlc_spring_purchase (id, customer_id) VALUES (1, 1)");
  }

  @AfterAll
  static void stop() {
    if (app != null) app.close();
  }

  // queryid ignores the comment, so without a reset an entry from an earlier test keeps the text
  // it was first stored with.
  @BeforeEach
  void resetStatements() throws SQLException {
    execute("SELECT pg_stat_statements_reset()");
    sent.clear();
  }

  static void execute(String... statements) throws SQLException {
    try (Connection conn = DriverManager.getConnection(jdbcUrl());
        Statement st = conn.createStatement()) {
      for (String sql : statements) st.execute(sql);
    }
  }

  static String get(String path) throws IOException, InterruptedException {
    HttpResponse<String> response = send(path);
    assertEquals(200, response.statusCode(), response.body());
    return response.body();
  }

  static HttpResponse<String> send(String path) throws IOException, InterruptedException {
    return HttpClient.newHttpClient()
        .send(HttpRequest.newBuilder(URI.create(baseUrl + path)).build(), HttpResponse.BodyHandlers.ofString());
  }

  /** The one statement pg_stat_statements stored that reads {@code table}. */
  static String recorded(String table) throws SQLException {
    List<String> texts = new ArrayList<>();
    try (Connection conn = DriverManager.getConnection(jdbcUrl());
        Statement st = conn.createStatement();
        ResultSet rs =
            st.executeQuery(
                "SELECT query FROM pg_stat_statements WHERE query ILIKE 'select%from " + table + " %'")) {
      while (rs.next()) texts.add(rs.getString(1));
    }
    assertEquals(1, texts.size(), texts.toString());
    return texts.get(0);
  }

  /** Query Doctor's reading of a trailing SQLCommenter comment (core/src/sql/analyzer.ts). */
  static Map<String, String> readTags(String query) {
    String end = query.strip();
    if (end.endsWith(";")) end = end.substring(0, end.length() - 1).strip();
    assertTrue(end.endsWith("*/"), query);
    String body = end.substring(end.lastIndexOf("/*") + 2, end.length() - 2).strip();
    Map<String, String> tags = new HashMap<>();
    for (String pair : body.split(",")) {
      String[] kv = pair.split("=");
      String value = kv[1];
      if (value.startsWith("'")) value = value.substring(1);
      if (value.endsWith("'")) value = value.substring(0, value.length() - 1);
      tags.put(kv[0].strip(), decode(value.replace("\\'", "'")));
    }
    return tags;
  }

  // decodeURIComponent, which unlike URLDecoder leaves `+` alone.
  static String decode(String s) {
    return URLDecoder.decode(s.replace("+", "%2B"), StandardCharsets.UTF_8);
  }

  /**
   * The controller's absolute path and the line that holds {@code code}: the controller runs from
   * target/test-classes, so sqlcommenter-hibernate finds its source file on disk.
   */
  static String lineOf(String code) throws IOException {
    return lineOf(CONTROLLER, "", code);
  }

  /** The absolute path of {@code file} and the first line holding {@code code} after {@code after}. */
  static String lineOf(String file, String after, String code) throws IOException {
    List<String> lines = Files.readAllLines(Path.of(file));
    String path = Path.of(file).toAbsolutePath().toString().replace('\\', '/');
    int from = 0;
    while (!lines.get(from).contains(after)) from++;
    for (int i = from; i < lines.size(); i++) {
      if (lines.get(i).contains(code)) return path + ":" + (i + 1);
    }
    throw new AssertionError(code + " is not in " + file + " after " + after);
  }

  static final String JPA_CALL = "customers.findById(id).orElseThrow().getName()";
  static final String MYBATIS_CALL = "names.find(id)";

  static int nextLine() {
    return StackWalker.getInstance().walk(s -> s.skip(1).findFirst()).orElseThrow().getLineNumber() + 1;
  }

  /** The tags of the one statement pg_stat_statements stored that starts with {@code prefix}. */
  static Map<String, String> storedTags(String prefix) throws SQLException {
    List<String> texts = storedStartingWith(prefix);
    assertEquals(1, texts.size(), texts.toString());
    return readTags(texts.get(0));
  }

  static List<Map<String, String>> sentTags(String prefix) {
    return sent.startingWith(prefix).stream().map(SpringBootEndToEndTest::readTags).toList();
  }

  static List<String> each(List<Map<String, String>> tags, String key) {
    return tags.stream().map(t -> t.get(key)).toList();
  }

  @Test
  void aRequestTagsItsQueryWithTheRouteMethodAndTheLineThatIssuedIt() throws Exception {
    assertEquals("a", get("/customers/1"));

    String text = recorded("sqlc_spring_customer");
    System.out.println("request query stored as: " + text);
    Map<String, String> tags = readTags(text);
    assertEquals("/customers/{id}", tags.get("route"));
    assertEquals("GET", tags.get("method"));
    assertEquals("Shop", tags.get("controller"));
    assertEquals("customer", tags.get("action"));
    assertEquals("spring", tags.get("framework"));
    assertEquals(lineOf("customers.findById(id)"), tags.get("file"));
    assertEquals("ShopController.customer", tags.get("func_name"));
    assertEquals("hibernate", tags.get("db_driver"));
  }

  /**
   * A servlet filter runs before Spring MVC picks a controller, so its statements carry the
   * request's method and no route, while the controller's carry the route.
   */
  @Test
  void aSessionLookupInAFilterCarriesTheMethodAndNoRoute() throws Exception {
    assertEquals("a", get("/customers/1"));

    for (String prefix : SESSION_LOOKUPS) {
      List<Map<String, String>> tags = sentTags(prefix);
      assertEquals(1, tags.size(), prefix);
      assertEquals(Set.of("db_driver", "file", "func_name", "method"), tags.get(0).keySet(), prefix);
      assertEquals("GET", tags.get(0).get("method"), prefix);
      assertEquals("SessionLookupFilter.doFilterInternal", tags.get(0).get("func_name"), prefix);
    }
    assertEquals(List.of("/customers/{id}"), each(sentTags(HIBERNATE), "route"));
  }

  /**
   * A request no controller method matches sends no route, and nothing of its path or query
   * string: Spring Boot answers it with a 404 from its static resource handler, then its error
   * controller.
   */
  @Test
  void anUnmatchedRequestSendsNoRouteAndNothingOfItsUrl() throws Exception {
    assertEquals(404, send("/reset-password/abc123?token=s3cret").statusCode());

    List<String> all = sent.startingWith("");
    assertTrue(all.size() >= 2, all.toString());
    for (String sql : all) {
      for (String part : List.of("reset-password", "abc123", "s3cret", "token")) {
        assertTrue(!sql.contains(part), part + " reached " + sql);
      }
    }
    for (String prefix : SESSION_LOOKUPS) {
      List<Map<String, String>> tags = sentTags(prefix);
      assertEquals(1, tags.size(), prefix);
      assertEquals(Set.of("db_driver", "file", "func_name", "method"), tags.get(0).keySet(), prefix);
      assertEquals("GET", tags.get(0).get("method"), prefix);
    }
  }

  @Test
  void aLazyLoadInARequestNamesTheRouteAndTheLineThatTouchedTheAssociation() throws Exception {
    assertEquals("a", get("/purchases/1/customer"));

    String text = recorded("sqlc_spring_customer");
    System.out.println("lazy load stored as: " + text);
    Map<String, String> tags = readTags(text);
    assertEquals("/purchases/{id}/customer", tags.get("route"));
    assertEquals(lineOf("purchase.getCustomer().getName()"), tags.get("file"));
    assertEquals("ShopController.purchaseCustomer", tags.get("func_name"));
  }

  @Test
  void aQueryOutsideARequestHasNoRoute() throws Exception {
    int line = nextLine();
    app.getBean(CustomerRepository.class).findById(1L);
    app.getBean(CustomerNameMapper.class).find(1L);

    String site = Path.of(TEST).toAbsolutePath().toString().replace('\\', '/') + ":";
    for (String prefix : List.of(HIBERNATE, MYBATIS)) {
      Map<String, String> tags = storedTags(prefix);
      assertEquals(Set.of("db_driver", "file", "func_name"), tags.keySet(), prefix);
      assertEquals(site + (prefix == HIBERNATE ? line : line + 1), tags.get("file"));
      assertEquals("SpringBootEndToEndTest.aQueryOutsideARequestHasNoRoute", tags.get("func_name"));
    }
  }

  @Test
  void twoRoutesThroughOneHandlerEachTagTheirOwnRoute() throws Exception {
    assertEquals("aa", get("/customers/1/name"));
    assertEquals("aa", get("/accounts/1/name"));

    for (String prefix : List.of(HIBERNATE, MYBATIS)) {
      List<Map<String, String>> tags = sentTags(prefix);
      assertEquals(List.of("/customers/{id}/name", "/accounts/{id}/name"), each(tags, "route"), prefix);
      String line = lineOf(KEYS_CONTROLLER, "String name(", prefix == HIBERNATE ? JPA_CALL : MYBATIS_CALL);
      assertEquals(List.of(line, line), each(tags, "file"), prefix);
      assertEquals(List.of("RequestKeysController.name", "RequestKeysController.name"), each(tags, "func_name"));
      // pg_stat_statements groups both requests' statements under one entry and keeps the
      // first one's text (SPEC.md section 3).
      assertEquals("/customers/{id}/name", storedTags(prefix).get("route"), prefix);
    }
  }

  @Test
  void aClassLevelMappingIsPartOfTheRoute() throws Exception {
    assertEquals("aa", get("/api/items/1"));

    for (String prefix : List.of(HIBERNATE, MYBATIS)) {
      List<Map<String, String>> tags = sentTags(prefix);
      assertEquals(List.of("/api/items/{id}"), each(tags, "route"), prefix);
      assertEquals(List.of("Item"), each(tags, "controller"), prefix);
      assertEquals(List.of("show"), each(tags, "action"), prefix);
    }
  }

  @Test
  void aTransactionalServiceInARequestTagsTheRouteAndTheLineInsideIt() throws Exception {
    assertEquals("aa", get("/customers/1/in-transaction"));
    assertTrue(app.getBean(CustomerService.class).ranInTransaction(), "Spring opened no transaction");

    for (String prefix : List.of(HIBERNATE, MYBATIS)) {
      Map<String, String> tags = storedTags(prefix);
      assertEquals("/customers/{id}/in-transaction", tags.get("route"), prefix);
      assertEquals(lineOf(SERVICE, "String name(", prefix == HIBERNATE ? JPA_CALL : MYBATIS_CALL), tags.get("file"));
      assertEquals("CustomerService.name", tags.get("func_name"));
    }
  }

  // MyBatis only: Spring's JPA transaction manager refuses a nested transaction, since its
  // Hibernate dialect cannot open a savepoint.
  @Test
  void aNestedTransactionInARequestTagsTheRouteAndTheLineInsideIt() throws Exception {
    assertEquals("a", get("/customers/1/on-a-savepoint"));
    assertTrue(app.getBean(CustomerService.class).ranOnASavepoint(), "Spring opened no savepoint");

    Map<String, String> tags = storedTags(MYBATIS);
    assertEquals("/customers/{id}/on-a-savepoint", tags.get("route"));
    assertEquals(lineOf(SERVICE, "String nameOnASavepoint(", MYBATIS_CALL), tags.get("file"));
    // A lambda is named after the method that holds it (SPEC.md section 2.2).
    assertEquals("CustomerService.nameOnASavepoint", tags.get("func_name"));
  }

  /**
   * The ORM packages read the request bound to the current thread, and Spring does not bind it to
   * a thread the app starts: a statement there names its line but no route. The README states
   * this limit.
   */
  @Test
  void aThreadStartedInARequestTagsItsLineButNoRoute() throws Exception {
    assertEquals("aa", get("/customers/1/on-another-thread"));

    for (String prefix : List.of(HIBERNATE, MYBATIS)) {
      Map<String, String> tags = storedTags(prefix);
      assertEquals(Set.of("db_driver", "file", "func_name"), tags.keySet(), prefix);
      assertEquals(
          lineOf(KEYS_CONTROLLER, "String onAnotherThread(", prefix == HIBERNATE ? JPA_CALL : MYBATIS_CALL),
          tags.get("file"));
      assertEquals("RequestKeysController.onAnotherThread", tags.get("func_name"));
    }
  }

  /**
   * Two requests on two routes run their statements at the same moment on two server threads, 30
   * times over. Every statement must carry the route of the request that sent it, which its
   * func_name identifies.
   */
  @Test
  void concurrentRequestsOnTwoRoutesDoNotLeakTheirRoutes() throws Exception {
    int rounds = 30;
    ExecutorService clients = Executors.newFixedThreadPool(2);
    try {
      for (int i = 0; i < rounds; i++) {
        List<Future<String>> requests =
            List.of(
                clients.submit(() -> get("/race/customers/1")),
                clients.submit(() -> get("/race/accounts/1")));
        for (Future<String> request : requests) assertEquals("aa", request.get(30, TimeUnit.SECONDS));
      }
    } finally {
      clients.shutdownNow();
    }

    Map<String, String> routeOf =
        Map.of(
            "RequestKeysController.raceCustomers", "/race/customers/{id}",
            "RequestKeysController.raceAccounts", "/race/accounts/{id}");
    for (String prefix : List.of(HIBERNATE, MYBATIS)) {
      String call = prefix == HIBERNATE ? JPA_CALL : MYBATIS_CALL;
      Map<String, String> fileOf =
          Map.of(
              "RequestKeysController.raceCustomers", lineOf(KEYS_CONTROLLER, "String raceCustomers(", call),
              "RequestKeysController.raceAccounts", lineOf(KEYS_CONTROLLER, "String raceAccounts(", call));
      List<Map<String, String>> tags = sentTags(prefix);
      assertEquals(2 * rounds, tags.size(), prefix);
      assertEquals(
          Map.of("RequestKeysController.raceCustomers", (long) rounds, "RequestKeysController.raceAccounts", (long) rounds),
          tags.stream().collect(Collectors.groupingBy(t -> t.get("func_name"), Collectors.counting())),
          prefix);
      for (Map<String, String> t : tags) {
        assertEquals(routeOf.get(t.get("func_name")), t.get("route"), prefix + " " + t);
        assertEquals(fileOf.get(t.get("func_name")), t.get("file"), prefix + " " + t);
      }
    }
  }

  static List<String> storedStartingWith(String prefix) throws SQLException {
    List<String> texts = new ArrayList<>();
    try (Connection conn = DriverManager.getConnection(jdbcUrl());
        PreparedStatement st = conn.prepareStatement("SELECT query FROM pg_stat_statements WHERE query ILIKE ? || '%'")) {
      st.setString(1, prefix);
      try (ResultSet rs = st.executeQuery()) {
        while (rs.next()) texts.add(rs.getString(1));
      }
    }
    return texts;
  }
}
