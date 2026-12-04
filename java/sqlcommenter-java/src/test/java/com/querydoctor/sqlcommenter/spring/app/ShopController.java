package com.querydoctor.sqlcommenter.spring.app;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class ShopController {
  private final CustomerRepository customers;
  private final PurchaseRepository purchases;

  public ShopController(CustomerRepository customers, PurchaseRepository purchases) {
    this.customers = customers;
    this.purchases = purchases;
  }

  @GetMapping("/customers/{id}")
  public String customer(@PathVariable("id") Long id) {
    return customers.findById(id).orElseThrow().getName();
  }

  // Open-in-view, Spring Boot's default, keeps the session open for the lazy load.
  @GetMapping("/purchases/{id}/customer")
  public String purchaseCustomer(@PathVariable("id") Long id) {
    Purchase purchase = purchases.findById(id).orElseThrow();
    return purchase.getCustomer().getName();
  }
}
