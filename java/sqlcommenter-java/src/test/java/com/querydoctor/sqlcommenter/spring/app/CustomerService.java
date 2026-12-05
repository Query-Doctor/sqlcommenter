package com.querydoctor.sqlcommenter.spring.app;

import javax.sql.DataSource;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.stereotype.Service;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Reads a customer inside transactions Spring opens. */
@Service
public class CustomerService {
  private final CustomerRepository customers;
  private final CustomerNameMapper names;
  private final TransactionTemplate jdbc;
  private final TransactionTemplate nested;
  private volatile boolean ranInTransaction;
  private volatile boolean ranOnASavepoint;

  public CustomerService(CustomerRepository customers, CustomerNameMapper names, DataSource dataSource) {
    this.customers = customers;
    this.names = names;
    // Spring's JPA transaction manager cannot open a savepoint (its Hibernate dialect has none),
    // so the nested transaction runs on a JDBC transaction manager, which MyBatis joins.
    DataSourceTransactionManager manager = new DataSourceTransactionManager(dataSource);
    this.jdbc = new TransactionTemplate(manager);
    this.nested = new TransactionTemplate(manager);
    this.nested.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
  }

  @Transactional
  public String name(Long id) {
    ranInTransaction = TransactionSynchronizationManager.isActualTransactionActive();
    String jpa = customers.findById(id).orElseThrow().getName();
    return jpa + names.find(id);
  }

  /** MyBatis only: a nested transaction on a savepoint inside an outer one. */
  public String nameOnASavepoint(Long id) {
    return jdbc.execute(
        outer ->
            nested.execute(
                inner -> {
                  ranOnASavepoint = inner.hasSavepoint();
                  return names.find(id);
                }));
  }

  /** Whether the last call to {@link #name} ran in a transaction. */
  public boolean ranInTransaction() {
    return ranInTransaction;
  }

  /** Whether the last call to {@link #nameOnASavepoint} ran on a savepoint. */
  public boolean ranOnASavepoint() {
    return ranOnASavepoint;
  }
}
