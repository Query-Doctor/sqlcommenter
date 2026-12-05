package com.querydoctor.sqlcommenter.hibernate;

import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.callSite;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.line;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.readTags;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.recorded;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.storedOnce;
import static org.junit.jupiter.api.Assertions.assertEquals;

import com.querydoctor.sqlcommenter.hibernate.EndToEnd.Customer;
import com.querydoctor.sqlcommenter.hibernate.EndToEnd.Purchase;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Savepoint;
import java.sql.Statement;
import java.util.Map;
import org.hibernate.Session;
import org.hibernate.SessionFactory;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

/**
 * Statements inside a transaction, including the writes Hibernate holds until it flushes.
 *
 * <p>A write is tagged with the line that called persist, merge or remove: that call is what asks
 * for the write, while the flush that sends it happens wherever Hibernate decides, often in
 * framework code (a {@code @Transactional} proxy committing) where the first app frame is some
 * caller that never touched the entity.
 */
@EnabledIfEnvironmentVariable(named = "SQLCOMMENTER_PG", matches = ".+")
class TransactionEndToEndTest {
  static final String FILE = EndToEnd.testFile(TransactionEndToEndTest.class);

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

  static void assertCallSite(String stored, int line, String method) {
    Map<String, String> tags = readTags(stored);
    assertEquals(FILE + ":" + line, callSite(tags), stored);
    assertEquals("TransactionEndToEndTest." + method, tags.get("func_name"), stored);
  }

  @Test
  void anInsertFlushedAtCommitTagsTheLineThatCalledPersist() throws SQLException {
    EntityManager em = factory.createEntityManager();
    em.getTransaction().begin();
    int line = line() + 1;
    em.persist(new Customer(100L, "persisted"));
    em.getTransaction().commit();
    em.close();

    assertCallSite(
        storedOnce("insert into sqlc_customer %"),
        line,
        "anInsertFlushedAtCommitTagsTheLineThatCalledPersist");
  }

  @Test
  void anUpdateFlushedAtCommitTagsTheLineThatCalledMerge() throws SQLException {
    EntityManager em = factory.createEntityManager();
    em.getTransaction().begin();
    int line = line() + 1;
    em.merge(new Customer(1L, "merged"));
    em.getTransaction().commit();
    em.close();

    assertCallSite(
        storedOnce("update sqlc_customer %"), line, "anUpdateFlushedAtCommitTagsTheLineThatCalledMerge");
  }

  @Test
  void aDeleteFlushedAtCommitTagsTheLineThatCalledRemove() throws SQLException {
    EntityManager setup = factory.createEntityManager();
    setup.getTransaction().begin();
    setup.persist(new Customer(101L, "removed"));
    setup.getTransaction().commit();
    setup.close();
    EndToEnd.resetStatements();

    EntityManager em = factory.createEntityManager();
    em.getTransaction().begin();
    Customer customer = em.find(Customer.class, 101L);
    int line = line() + 1;
    em.remove(customer);
    em.getTransaction().commit();
    em.close();

    assertCallSite(
        storedOnce("delete from sqlc_customer %"), line, "aDeleteFlushedAtCommitTagsTheLineThatCalledRemove");
  }

  @Test
  void anInsertFlushedBeforeAQueryTagsTheLineThatCalledPersist() throws SQLException {
    EntityManager em = factory.createEntityManager();
    em.getTransaction().begin();
    int persistLine = line() + 1;
    em.persist(new Customer(102L, "flushed early"));
    int queryLine = line() + 1;
    em.createQuery("select c from Customer c where c.name = :n", Customer.class).setParameter("n", "x").getResultList();
    em.getTransaction().rollback();
    em.close();

    String method = "anInsertFlushedBeforeAQueryTagsTheLineThatCalledPersist";
    assertCallSite(storedOnce("insert into sqlc_customer %"), persistLine, method);
    assertCallSite(recorded("sqlc_customer"), queryLine, method);
  }

  // No app call asks for this write: the entity changed through a field. The line that flushed it
  // is the only one the stack holds, and the best one left.
  @Test
  void anUpdateFoundByDirtyCheckingTagsTheLineThatFlushedIt() throws SQLException {
    EntityManager em = factory.createEntityManager();
    em.getTransaction().begin();
    Customer customer = em.find(Customer.class, 1L);
    customer.name = "dirty";
    int line = line() + 1;
    em.getTransaction().commit();
    em.close();

    assertCallSite(
        storedOnce("update sqlc_customer %"), line, "anUpdateFoundByDirtyCheckingTagsTheLineThatFlushedIt");
  }

  @Test
  void statementsInsideTheTransactionCallbackTagTheLineInTheCallback() throws SQLException {
    int persistLine = line() + 3;
    int queryLine = line() + 3;
    factory.unwrap(SessionFactory.class).inTransaction(session -> {
      session.persist(new Customer(103L, "in callback"));
      session.createSelectionQuery("from Purchase where status = :s", Purchase.class).setParameter("s", "x").getResultList();
    });

    String method = "statementsInsideTheTransactionCallbackTagTheLineInTheCallback";
    assertCallSite(storedOnce("insert into sqlc_customer %"), persistLine, method);
    assertCallSite(recorded("sqlc_purchase"), queryLine, method);
  }

  // Hibernate and JPA have no savepoint API, and Spring's nested transactions do not support JPA,
  // so an app opens one on the session's JDBC connection.
  @Test
  void statementsInsideASavepointTagTheirOwnLines() throws SQLException {
    Session session = factory.createEntityManager().unwrap(Session.class);
    session.getTransaction().begin();
    Savepoint[] savepoint = new Savepoint[1];
    session.doWork(connection -> savepoint[0] = connection.setSavepoint());
    int queryLine = line() + 1;
    session.createSelectionQuery("from Purchase where status = :s", Purchase.class).setParameter("s", "x").getResultList();
    int persistLine = line() + 1;
    session.persist(new Customer(104L, "in savepoint"));
    session.flush();
    session.doWork(connection -> connection.rollback(savepoint[0]));
    session.getTransaction().commit();
    session.close();

    String method = "statementsInsideASavepointTagTheirOwnLines";
    assertCallSite(recorded("sqlc_purchase"), queryLine, method);
    assertCallSite(storedOnce("insert into sqlc_customer %"), persistLine, method);
    try (Connection conn = DriverManager.getConnection(EndToEnd.jdbcUrl());
        Statement st = conn.createStatement();
        ResultSet rs = st.executeQuery("SELECT count(*) FROM sqlc_customer WHERE id = 104")) {
      rs.next();
      assertEquals(0, rs.getInt(1), "the insert ran inside the savepoint it was rolled back to");
    }
  }
}
