package com.querydoctor.sqlcommenter.spring.app;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** Mapped under a class-level prefix, and package-private, as the controller in the guides is. */
@RestController
@RequestMapping("/api/items")
class ItemController {
  private final CustomerRepository customers;
  private final CustomerNameMapper names;

  ItemController(CustomerRepository customers, CustomerNameMapper names) {
    this.customers = customers;
    this.names = names;
  }

  @GetMapping("/{id}")
  String show(@PathVariable("id") long id) {
    String jpa = customers.findById(id).orElseThrow().getName();
    return jpa + names.find(id);
  }
}
