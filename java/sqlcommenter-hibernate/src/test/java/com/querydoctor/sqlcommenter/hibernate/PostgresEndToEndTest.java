package com.querydoctor.sqlcommenter.hibernate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import jakarta.persistence.Entity;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import jakarta.persistence.FetchType;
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
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.data.repository.Repository;
import org.springframework.web.context.request.RequestContextHolder;

/**
 * End to end: the comment reaches Postgres and Query Doctor reads the call site from it.
 *
 * <p>Needs a Postgres with pg_stat_statements loaded, named in SQLCOMMENTER_PG as
 * {@code user:password@host:port/db}; without it these tests are skipped.
 */
@EnabledIfEnvironmentVariable(named = "SQLCOMMENTER_PG", matches = ".+")
class PostgresEndToEndTest {
  static final String FILE =
      SourcePathsTest.moduleFile("src/test/java/com/querydoctor/sqlcommenter/hibernate/PostgresEndToEndTest.java");

  @Entity(name = "Customer")
  @Table(name = "sqlc_customer")
  public static class Customer {
    @Id public Long id;
    public String name;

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

  public interface PurchaseRepository extends Repository<Purchase, Long> {
    List<Purchase> findByStatus(String status);
  }

  static EntityManagerFactory factory;

  static String jdbcUrl() {
    Matcher m = Pattern.compile("(.+):(.+)@(.+)").matcher(System.getenv("SQLCOMMENTER_PG"));
    assertTrue(m.matches());
    return "jdbc:postgresql://" + m.group(3) + "?user=" + m.group(1) + "&password=" + m.group(2);
  }

  @BeforeAll
  static void start() {
    factory =
        new Configuration()
            .addAnnotatedClass(Customer.class)
            .addAnnotatedClass(Purchase.class)
            .setProperty("hibernate.connection.url", jdbcUrl())
            .setProperty("hibernate.hbm2ddl.auto", "create-drop")
            .setProperty(
                "hibernate.session_factory.statement_inspector",
                SqlCommenterStatementInspector.class.getName())
            .buildSessionFactory();
    EntityManager em = factory.createEntityManager();
    em.getTransaction().begin();
    Customer customer = new Customer();
    customer.id = 1L;
    customer.name = "a";
    em.persist(customer);
    Purchase purchase = new Purchase();
    purchase.id = 1L;
    purchase.status = "open";
    purchase.customer = customer;
    em.persist(purchase);
    em.getTransaction().commit();
    em.close();
  }

  @AfterAll
  static void stop() {
    if (factory != null) factory.close();
  }

  @BeforeEach
  void resetStatements() throws SQLException {
    // queryid ignores the comment, so without a reset an entry from an earlier test keeps
    // the text it was first stored with.
    try (Connection conn = DriverManager.getConnection(jdbcUrl());
        Statement st = conn.createStatement()) {
      st.execute("SELECT pg_stat_statements_reset()");
    }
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

  /** Query Doctor's callerPath plus the line it strips off. */
  static String callSite(Map<String, String> tags) {
    return tags.get("file").split(";")[0].strip();
  }

  static int line() {
    return StackWalker.getInstance().walk(s -> s.skip(1).findFirst()).orElseThrow().getLineNumber();
  }

  @Test
  void anEntityManagerFindTagsTheCallSite() throws SQLException {
    EntityManager em = factory.createEntityManager();
    int line = line() + 1;
    em.find(Customer.class, 1L);
    em.close();

    Map<String, String> tags = readTags(recorded("sqlc_customer"));
    assertEquals(FILE + ":" + line, callSite(tags));
    assertEquals("PostgresEndToEndTest.anEntityManagerFindTagsTheCallSite", tags.get("func_name"));
    assertEquals("hibernate", tags.get("db_driver"));
  }

  @Test
  void aStatementInASpringRequestCarriesTheRouteAndMethod() throws SQLException {
    RequestContextHolder.setRequestAttributes(
        new RequestTagsTest.FakeRequestAttributes(
            Map.of(RequestTagsTest.ATTRIBUTE, Map.of("route", "/customers/{id}", "method", "GET"))));
    try {
      EntityManager em = factory.createEntityManager();
      int line = line() + 1;
      em.find(Customer.class, 1L);
      em.close();

      String text = recorded("sqlc_customer");
      System.out.println("request statement stored as: " + text);
      Map<String, String> tags = readTags(text);
      assertEquals("/customers/{id}", tags.get("route"));
      assertEquals("GET", tags.get("method"));
      assertEquals(FILE + ":" + line, callSite(tags));
    } finally {
      RequestContextHolder.resetRequestAttributes();
    }
  }

  @Test
  void aJpqlQueryTagsTheCallSite() throws SQLException {
    EntityManager em = factory.createEntityManager();
    int line = line() + 1;
    em.createQuery("select p from Purchase p where p.status = :s", Purchase.class).setParameter("s", "open").getResultList();
    em.close();

    assertEquals(FILE + ":" + line, callSite(readTags(recorded("sqlc_purchase"))));
  }

  @Test
  void aLazyLoadTagsTheLineThatTouchedTheAssociation() throws SQLException {
    EntityManager em = factory.createEntityManager();
    Purchase purchase = em.find(Purchase.class, 1L);
    int line = line() + 1;
    assertEquals("a", purchase.getCustomer().getName());
    em.close();

    String text = recorded("sqlc_customer");
    System.out.println("lazy load stored as: " + text);
    assertEquals(FILE + ":" + line, callSite(readTags(text)));
  }

  @Test
  void aSpringDataRepositoryMethodTagsItsCaller() throws SQLException {
    EntityManager em = factory.createEntityManager();
    PurchaseRepository repository = new JpaRepositoryFactory(em).getRepository(PurchaseRepository.class);
    int line = line() + 1;
    assertEquals(1, repository.findByStatus("open").size());
    em.close();

    Map<String, String> tags = readTags(recorded("sqlc_purchase"));
    assertEquals(FILE + ":" + line, callSite(tags));
    assertEquals("PostgresEndToEndTest.aSpringDataRepositoryMethodTagsItsCaller", tags.get("func_name"));
  }
}
