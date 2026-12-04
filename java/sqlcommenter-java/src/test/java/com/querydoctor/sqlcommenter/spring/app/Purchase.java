package com.querydoctor.sqlcommenter.spring.app;

import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;

@Entity
@Table(name = "sqlc_spring_purchase")
public class Purchase {
  @Id public Long id;

  @ManyToOne(fetch = FetchType.LAZY)
  public Customer customer;

  public Customer getCustomer() {
    return customer;
  }
}
