package com.querydoctor.sqlcommenter.hibernate;

import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.callSite;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.line;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.readTags;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.recorded;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.storedOnce;
import static org.junit.jupiter.api.Assertions.assertEquals;

import com.querydoctor.sqlcommenter.hibernate.EndToEnd.Customer;
import com.querydoctor.sqlcommenter.hibernate.EndToEnd.Note;
import com.querydoctor.sqlcommenter.hibernate.EndToEnd.Purchase;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import jakarta.persistence.TypedQuery;
import java.sql.SQLException;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.data.repository.Repository;
import org.springframework.web.context.request.RequestContextHolder;

/**
 * End to end: the comment reaches Postgres and Query Doctor reads the call site from it.
 *
 * <p>Needs a Postgres with pg_stat_statements loaded, named in SQLCOMMENTER_PG as
 * {@code user:password@host:port/db}; see {@link NeedsPostgres} for what happens without it.
 */
@ExtendWith(NeedsPostgres.class)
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
      assertEquals("PostgresEndToEndTest.aStatementInASpringRequestCarriesTheRouteAndMethod", tags.get("func_name"));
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

    Map<String, String> tags = readTags(recorded("sqlc_purchase"));
    assertEquals(FILE + ":" + line, callSite(tags));
    assertEquals("PostgresEndToEndTest.aJpqlQueryTagsTheCallSite", tags.get("func_name"));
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
    Map<String, String> tags = readTags(text);
    assertEquals(FILE + ":" + line, callSite(tags));
    assertEquals("PostgresEndToEndTest.aLazyLoadTagsTheLineThatTouchedTheAssociation", tags.get("func_name"));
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

  @Test
  void aQueryOnAThreadTheAppStartedTagsTheLineInTheTask() throws Exception {
    ExecutorService pool = Executors.newSingleThreadExecutor();
    try {
      int line = line() + 3;
      pool.submit(() -> {
        EntityManager em = factory.createEntityManager();
        em.find(Customer.class, 1L);
        em.close();
      }).get();

      Map<String, String> tags = readTags(recorded("sqlc_customer"));
      assertEquals(FILE + ":" + line, callSite(tags));
      assertEquals("PostgresEndToEndTest.aQueryOnAThreadTheAppStartedTagsTheLineInTheTask", tags.get("func_name"));
    } finally {
      pool.shutdown();
    }
  }

  @Test
  void aQueryInAContinuationTagsTheLineInTheContinuation() throws Exception {
    EntityManager em = factory.createEntityManager();
    int line = line() + 2;
    CompletableFuture.supplyAsync(() -> 1L)
        .thenApplyAsync(id -> em.find(Customer.class, id))
        .get();
    em.close();

    Map<String, String> tags = readTags(recorded("sqlc_customer"));
    assertEquals(FILE + ":" + line, callSite(tags));
    assertEquals("PostgresEndToEndTest.aQueryInAContinuationTagsTheLineInTheContinuation", tags.get("func_name"));
  }

  @Test
  void aQueryWithNoAppFrameOnTheStackSendsNoFileAndNoFuncName() throws Exception {
    EntityManager em = factory.createEntityManager();
    TypedQuery<Customer> query =
        em.createQuery("select c from Customer c where c.name = :n", Customer.class).setParameter("n", "a");
    // A method reference adds no frame of its own, so the pool thread runs only JDK and Hibernate code.
    CompletableFuture.supplyAsync(query::getResultList).get();
    em.close();

    assertEquals(Map.of("db_driver", "hibernate"), readTags(recorded("sqlc_customer")));
  }

  @Test
  void aStatementEndingInASemicolonKeepsItsTagsInPostgres() throws SQLException {
    EntityManager em = factory.createEntityManager();
    int line = line() + 1;
    em.createNativeQuery("select id from sqlc_customer where name = 'a';").getResultList();
    em.close();

    String text = storedOnce("select id from sqlc_customer %");
    Map<String, String> tags = readTags(text);
    assertEquals(FILE + ":" + line, callSite(tags), text);
    assertEquals("PostgresEndToEndTest.aStatementEndingInASemicolonKeepsItsTagsInPostgres", tags.get("func_name"));
  }

  @Test
  void aStatementAlreadyEndingInACommentReachesPostgresUnchanged() throws SQLException {
    EntityManager em = factory.createEntityManager();
    em.createNativeQuery("select name from sqlc_customer where id = 1 /*app='x'*/").getResultList();
    em.close();

    String text = storedOnce("select name from sqlc_customer %");
    assertEquals("select name from sqlc_customer where id = $1 /*app='x'*/", text);
  }

  /**
   * A limit, pinned: on default settings Hibernate asks pgjdbc for an identity insert's generated
   * key, and the driver appends RETURNING after the comment, so the comment no longer ends the
   * statement and Query Doctor does not read it. {@code hibernate.jdbc.use_get_generated_keys=false}
   * avoids it, as TransactionEndToEndTest shows.
   */
  @Test
  void anIdentityInsertGetsTheDriversReturningAfterTheComment() throws SQLException {
    EntityManager em = factory.createEntityManager();
    em.getTransaction().begin();
    Note note = new Note();
    note.text = "new";
    int line = line() + 1;
    em.persist(note);
    em.getTransaction().commit();
    em.close();

    String tag =
        "/*db_driver='hibernate',file='"
            + Comments.encodeUriComponent(FILE + ":" + line)
            + "',func_name='PostgresEndToEndTest.anIdentityInsertGetsTheDriversReturningAfterTheComment'*/";
    assertEquals("insert into sqlc_note (text) values ($1)" + tag + "\nRETURNING *", storedOnce("insert into sqlc_note %"));
  }
}
