package com.acme.shop;

import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import org.apache.ibatis.session.SqlSession;
import org.apache.ibatis.session.SqlSessionFactory;

/** The app code whose call sites the comments must name. */
public class OrderService {
  private final EntityManagerFactory hibernate;
  private final SqlSessionFactory mybatis;

  public OrderService(EntityManagerFactory hibernate, SqlSessionFactory mybatis) {
    this.hibernate = hibernate;
    this.mybatis = mybatis;
  }

  public Customer findCustomer(long id) {
    EntityManager em = hibernate.createEntityManager();
    try {
      return em.find(Customer.class, id);
    } finally {
      em.close();
    }
  }

  public long countOpenPurchases() {
    try (SqlSession session = mybatis.openSession()) {
      return session.getMapper(PurchaseMapper.class).countByStatus("open");
    }
  }
}
