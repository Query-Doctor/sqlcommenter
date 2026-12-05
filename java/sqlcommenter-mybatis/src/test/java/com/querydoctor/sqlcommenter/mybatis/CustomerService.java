package com.querydoctor.sqlcommenter.mybatis;

import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** A Spring bean whose methods run in a transaction Spring opens and commits around them. */
public class CustomerService {
  private final CustomerMapper customers;

  private volatile boolean ranInTransaction;

  public CustomerService(CustomerMapper customers) {
    this.customers = customers;
  }

  @Transactional
  public String nameInTransaction(long id) {
    ranInTransaction = TransactionSynchronizationManager.isActualTransactionActive();
    return customers.findCustomer(id).getName();
  }

  /** Whether the last call ran in a transaction, so a test can tell Spring opened one. */
  public boolean ranInTransaction() {
    return ranInTransaction;
  }
}
