package com.querydoctor.sqlcommenter.spring;

import static com.querydoctor.sqlcommenter.spring.SpringBootEndToEndTest.HIBERNATE;
import static com.querydoctor.sqlcommenter.spring.SpringBootEndToEndTest.MYBATIS;
import static com.querydoctor.sqlcommenter.spring.SpringBootEndToEndTest.jdbcUrl;
import static com.querydoctor.sqlcommenter.spring.SpringBootEndToEndTest.requirePostgres;
import static org.junit.jupiter.api.Assertions.assertEquals;

import com.querydoctor.sqlcommenter.spring.app.ShopApp;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;

/**
 * The same app deployed under a context path, with its DispatcherServlet mapped under a path of
 * its own: the route is the whole pattern a request matched, both prefixes included.
 */
class MountedAppEndToEndTest {
  static final SentSql sent = new SentSql();
  static ConfigurableApplicationContext app;
  static String baseUrl;

  @BeforeAll
  static void start() throws SQLException {
    requirePostgres();
    app =
        new SpringApplicationBuilder(ShopApp.class)
            .initializers(context -> context.getBeanFactory().addBeanPostProcessor(sent))
            .properties(
                "server.port=0",
                "server.servlet.context-path=/shop",
                "spring.mvc.servlet.path=/mvc",
                "spring.datasource.url=" + jdbcUrl(),
                "spring.jpa.hibernate.ddl-auto=create-drop",
                "spring.jpa.properties.hibernate.session_factory.statement_inspector="
                    + "com.querydoctor.sqlcommenter.hibernate.SqlCommenterStatementInspector")
            .run();
    baseUrl = "http://127.0.0.1:" + app.getEnvironment().getProperty("local.server.port");
    try (Connection conn = DriverManager.getConnection(jdbcUrl());
        Statement st = conn.createStatement()) {
      st.execute("INSERT INTO sqlc_spring_customer (id, name) VALUES (1, 'a')");
    }
  }

  @AfterAll
  static void stop() {
    if (app != null) app.close();
  }

  @BeforeEach
  void clear() {
    sent.clear();
  }

  static List<String> routesOf(String path) throws Exception {
    HttpResponse<String> response =
        HttpClient.newHttpClient()
            .send(HttpRequest.newBuilder(URI.create(baseUrl + path)).build(), HttpResponse.BodyHandlers.ofString());
    assertEquals(200, response.statusCode(), response.body());
    return List.of(HIBERNATE, MYBATIS).stream()
        .flatMap(prefix -> sent.startingWith(prefix).stream())
        .map(SpringBootEndToEndTest::readTags)
        .map(tags -> tags.get("route"))
        .toList();
  }

  @Test
  void theRouteStartsWithTheContextPathAndTheServletPath() throws Exception {
    assertEquals(
        List.of("/shop/mvc/customers/{id}/name", "/shop/mvc/customers/{id}/name"),
        routesOf("/shop/mvc/customers/1/name"));
  }

  @Test
  void aClassLevelMappingFollowsBothPrefixes() throws Exception {
    assertEquals(
        List.of("/shop/mvc/api/items/{id}", "/shop/mvc/api/items/{id}"), routesOf("/shop/mvc/api/items/1"));
  }

  @Test
  void aSessionLookupBeforeTheControllerStillCarriesNoRoute() throws Exception {
    routesOf("/shop/mvc/customers/1/name");
    for (String prefix : SpringBootEndToEndTest.SESSION_LOOKUPS) {
      List<Map<String, String>> tags = sent.startingWith(prefix).stream().map(SpringBootEndToEndTest::readTags).toList();
      assertEquals(1, tags.size(), prefix);
      assertEquals(null, tags.get(0).get("route"), prefix);
      assertEquals("GET", tags.get(0).get("method"), prefix);
    }
  }
}
