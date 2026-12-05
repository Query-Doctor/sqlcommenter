package com.querydoctor.sqlcommenter.hibernate;

import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.callSite;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.line;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.readTags;
import static com.querydoctor.sqlcommenter.hibernate.EndToEnd.storedOnce;
import static org.junit.jupiter.api.Assertions.assertEquals;

import com.querydoctor.sqlcommenter.hibernate.EndToEnd.Customer;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import java.sql.SQLException;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.transaction.annotation.AnnotationTransactionAttributeSource;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.interceptor.TransactionInterceptor;

/**
 * A {@code @Transactional} method. Spring's nested transactions are not tested here: with JPA they
 * throw NestedTransactionNotSupportedException, since HibernateJpaDialect has no savepoint support.
 */
@EnabledIfEnvironmentVariable(named = "SQLCOMMENTER_PG", matches = ".+")
class SpringTransactionEndToEndTest {
  static final String FILE = EndToEnd.testFile(SpringTransactionEndToEndTest.class);

  static EntityManagerFactory factory;
  static JpaTransactionManager transactions;
  static EntityManager em;

  @BeforeAll
  static void start() {
    factory = EndToEnd.factory();
    transactions = new JpaTransactionManager(factory);
    em = SharedEntityManagerCreator.createSharedEntityManager(factory);
  }

  @AfterAll
  static void stop() {
    if (factory != null) factory.close();
  }

  @BeforeEach
  void resetStatements() throws SQLException {
    EndToEnd.resetStatements();
  }

  static void assertCallSite(String stored, int line, String funcName) {
    Map<String, String> tags = readTags(stored);
    assertEquals(FILE + ":" + line, callSite(tags), stored);
    assertEquals(funcName, tags.get("func_name"), stored);
  }

  public interface CustomerService {
    void create(long id);
  }

  public static class TransactionalCustomerService implements CustomerService {
    static int persistLine;

    @Override
    @Transactional
    public void create(long id) {
      persistLine = line() + 1;
      em.persist(new Customer(id, "service"));
    }
  }

  // The commit runs in Spring's interceptor after create returns, so the stack at the flush holds
  // only this test method, the service's caller.
  @Test
  void anInsertFromATransactionalMethodTagsTheLineInThatMethod() throws SQLException {
    ProxyFactory proxies = new ProxyFactory(new TransactionalCustomerService());
    proxies.addInterface(CustomerService.class);
    proxies.addAdvice(new TransactionInterceptor(transactions, new AnnotationTransactionAttributeSource()));
    CustomerService service = (CustomerService) proxies.getProxy();

    service.create(200L);

    assertCallSite(
        storedOnce("insert into sqlc_customer %"),
        TransactionalCustomerService.persistLine,
        "SpringTransactionEndToEndTest.TransactionalCustomerService.create");
  }
}
