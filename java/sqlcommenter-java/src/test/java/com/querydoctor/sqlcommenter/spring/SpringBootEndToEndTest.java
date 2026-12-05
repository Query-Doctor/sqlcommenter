package com.querydoctor.sqlcommenter.spring;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.querydoctor.sqlcommenter.spring.app.CustomerRepository;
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
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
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
 * <p>Needs a Postgres with pg_stat_statements loaded, named in SQLCOMMENTER_PG as {@code
 * user:password@host:port/db}; without it these tests are skipped, unless SQLCOMMENTER_REQUIRE_PG
 * is set, as CI sets it, and then they fail.
 */
class SpringBootEndToEndTest {
  static final String CONTROLLER = "src/test/java/com/querydoctor/sqlcommenter/spring/app/ShopController.java";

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
  }

  static void execute(String... statements) throws SQLException {
    try (Connection conn = DriverManager.getConnection(jdbcUrl());
        Statement st = conn.createStatement()) {
      for (String sql : statements) st.execute(sql);
    }
  }

  static String get(String path) throws IOException, InterruptedException {
    HttpResponse<String> response =
        HttpClient.newHttpClient()
            .send(
                HttpRequest.newBuilder(URI.create(baseUrl + path)).build(),
                HttpResponse.BodyHandlers.ofString());
    assertEquals(200, response.statusCode(), response.body());
    return response.body();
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
    List<String> lines = Files.readAllLines(Path.of(CONTROLLER));
    String path = Path.of(CONTROLLER).toAbsolutePath().toString().replace('\\', '/');
    for (int i = 0; i < lines.size(); i++) {
      if (lines.get(i).contains(code)) return path + ":" + (i + 1);
    }
    throw new AssertionError(code + " is not in " + CONTROLLER);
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
    app.getBean(CustomerRepository.class).findById(1L);

    Map<String, String> tags = readTags(recorded("sqlc_spring_customer"));
    assertNull(tags.get("route"));
    assertNull(tags.get("method"));
    assertNull(tags.get("controller"));
    assertEquals("SpringBootEndToEndTest.aQueryOutsideARequestHasNoRoute", tags.get("func_name"));
  }
}
