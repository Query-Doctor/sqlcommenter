package com.querydoctor.sqlcommenter.hibernate;

import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.callSite;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.line;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.readTags;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.recorded;
import static org.junit.jupiter.api.Assertions.assertEquals;

import com.querydoctor.sqlcommenter.hibernate.EndToEnd.Customer;
import com.querydoctor.sqlcommenter.hibernate.EndToEnd.Purchase;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import java.sql.SQLException;
import java.util.List;
import java.util.Map;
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
  static final String FILE = EndToEnd.testFile(PostgresEndToEndTest.class);

  public interface PurchaseRepository extends Repository<Purchase, Long> {
    List<Purchase> findByStatus(String status);
  }

  static EntityManagerFactory factory;

  @BeforeAll
  static void start() {
    factory = EndToEnd.factory();
  }

  @AfterAll
  static void stop() {
    if (factory != null) factory.close();
  }

  @BeforeEach
  void resetStatements() throws SQLException {
    EndToEnd.resetStatements();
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
