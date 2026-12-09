package com.querydoctor.sqlcommenter.spring.app;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

public interface CustomerRepository extends JpaRepository<Customer, Long> {
  @Query(value = "select count(*) as jpa_sessions from sqlc_spring_customer", nativeQuery = true)
  long countSessions();
}
