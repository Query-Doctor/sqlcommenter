package com.querydoctor.sqlcommenter.spring.app;

import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

@Entity
@Table(name = "sqlc_spring_customer")
public class Customer {
  @Id public Long id;
  public String name;

  public String getName() {
    return name;
  }
}
