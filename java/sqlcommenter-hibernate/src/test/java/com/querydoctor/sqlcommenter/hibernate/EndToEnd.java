package com.querydoctor.sqlcommenter.hibernate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import jakarta.persistence.CollectionTable;
import jakarta.persistence.ElementCollection;
import jakarta.persistence.Entity;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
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
import org.hibernate.cfg.Configuration;

/**
 * The Postgres fixture every end-to-end test shares: two entities, a session factory with the
 * inspector registered, and Query Doctor's reading of what pg_stat_statements stored.
 *
 * <p>Needs a Postgres with pg_stat_statements loaded, named in SQLCOMMENTER_PG as
 * {@code user:password@host:port/db}.
 */
final class EndToEnd {
  private EndToEnd() {}

  @Entity(name = "Customer")
  @Table(name = "sqlc_customer")
  public static class Customer {
    @Id public Long id;
    public String name;

    public Customer() {}

    Customer(long id, String name) {
      this.id = id;
      this.name = name;
    }

    public String getName() {
      return name;
    }
  }

  @Entity(name = "Purchase")
  @Table(name = "sqlc_purchase")
  public static class Purchase {
    @Id public Long id;
    public String status;

    @ManyToOne(fetch = FetchType.LAZY)
    public Customer customer;

    public Customer getCustomer() {
      return customer;
    }
  }

  /** An identity id, so persist inserts at once, and a collection table, written at flush. */
  @Entity(name = "Note")
  @Table(name = "sqlc_note")
  public static class Note {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    public Long id;

    public String text;

    @ElementCollection
    @CollectionTable(name = "sqlc_note_label")
    public List<String> labels = new ArrayList<>();
  }

  static String jdbcUrl() {
    Matcher m = Pattern.compile("(.+):(.+)@(.+)").matcher(System.getenv("SQLCOMMENTER_PG"));
    assertTrue(m.matches());
    return "jdbc:postgresql://" + m.group(3) + "?user=" + m.group(1) + "&password=" + m.group(2);
  }

  /** A factory over fresh tables holding customer 1 and its open purchase 1. */
  static EntityManagerFactory factory(Map<String, Object> settings) {
    Configuration configuration =
        new Configuration()
            .addAnnotatedClass(Customer.class)
            .addAnnotatedClass(Purchase.class)
            .addAnnotatedClass(Note.class)
            .setProperty("hibernate.connection.url", jdbcUrl())
            .setProperty("hibernate.hbm2ddl.auto", "create-drop")
            .setProperty(
                "hibernate.session_factory.statement_inspector",
                SqlCommenterStatementInspector.class.getName());
    configuration.getProperties().putAll(settings);
    EntityManagerFactory factory = configuration.buildSessionFactory();
    EntityManager em = factory.createEntityManager();
    em.getTransaction().begin();
    Customer customer = new Customer(1L, "a");
    em.persist(customer);
    Purchase purchase = new Purchase();
    purchase.id = 1L;
    purchase.status = "open";
    purchase.customer = customer;
    em.persist(purchase);
    em.getTransaction().commit();
    em.close();
    return factory;
  }

  static EntityManagerFactory factory() {
    return factory(Map.of());
  }

  // queryid ignores the comment, so without a reset an entry from an earlier test keeps the text
  // it was first stored with.
  static void resetStatements() throws SQLException {
    try (Connection conn = DriverManager.getConnection(jdbcUrl());
        Statement st = conn.createStatement()) {
      st.execute("SELECT pg_stat_statements_reset()");
    }
  }

  /** Every statement text pg_stat_statements stored that matches {@code pattern} (ILIKE). */
  static List<String> stored(String pattern) throws SQLException {
    List<String> texts = new ArrayList<>();
    try (Connection conn = DriverManager.getConnection(jdbcUrl());
        Statement st = conn.createStatement();
        ResultSet rs =
            st.executeQuery("SELECT query FROM pg_stat_statements WHERE query ILIKE '" + pattern + "'")) {
      while (rs.next()) texts.add(rs.getString(1));
    }
    return texts;
  }

  /** The one statement pg_stat_statements stored that matches {@code pattern} (ILIKE). */
  static String storedOnce(String pattern) throws SQLException {
    List<String> texts = stored(pattern);
    assertEquals(1, texts.size(), texts.toString());
    return texts.get(0);
  }

  /** The one statement pg_stat_statements stored that reads {@code table}. */
  static String recorded(String table) throws SQLException {
    return storedOnce("select%from " + table + " %");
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

  /** Query Doctor's callerPath plus the line it strips off. */
  static String callSite(Map<String, String> tags) {
    return tags.get("file").split(";")[0].strip();
  }

  /** The line this is called from. */
  static int line() {
    return StackWalker.getInstance().walk(s -> s.skip(1).findFirst()).orElseThrow().getLineNumber();
  }

  /** The absolute path of a test source file in this module, as {@code file} names it. */
  static String testFile(Class<?> test) {
    return SourcePathsTest.moduleFile(
        "src/test/java/" + test.getName().replace('.', '/') + ".java");
  }
}
