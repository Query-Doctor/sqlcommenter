package com.querydoctor.sqlcommenter.spring.app;

import java.util.concurrent.BrokenBarrierException;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

/** Each handler reads one customer through Hibernate, then through MyBatis. */
@RestController
public class RequestKeysController {
  private final CustomerRepository customers;
  private final CustomerNameMapper names;
  private final CustomerService service;
  private final ExecutorService worker = Executors.newSingleThreadExecutor();

  /** Holds each race request until the other one has arrived, so the two run together. */
  public static final CyclicBarrier RACE = new CyclicBarrier(2);

  public RequestKeysController(CustomerRepository customers, CustomerNameMapper names, CustomerService service) {
    this.customers = customers;
    this.names = names;
    this.service = service;
  }

  // Two routes, one handler: the same lines run under either route.
  @GetMapping({"/customers/{id}/name", "/accounts/{id}/name"})
  public String name(@PathVariable("id") Long id) {
    String jpa = customers.findById(id).orElseThrow().getName();
    return jpa + names.find(id);
  }

  @GetMapping("/customers/{id}/in-transaction")
  public String inTransaction(@PathVariable("id") Long id) {
    return service.name(id);
  }

  @GetMapping("/customers/{id}/on-a-savepoint")
  public String onASavepoint(@PathVariable("id") Long id) {
    return service.nameOnASavepoint(id);
  }

  @GetMapping("/customers/{id}/on-another-thread")
  public String onAnotherThread(@PathVariable("id") Long id) throws InterruptedException, ExecutionException {
    return worker
        .submit(
            () -> {
              String jpa = customers.findById(id).orElseThrow().getName();
              return jpa + names.find(id);
            })
        .get();
  }

  @GetMapping("/race/customers/{id}")
  public String raceCustomers(@PathVariable("id") Long id)
      throws InterruptedException, BrokenBarrierException, TimeoutException {
    RACE.await(10, TimeUnit.SECONDS);
    String jpa = customers.findById(id).orElseThrow().getName();
    return jpa + names.find(id);
  }

  @GetMapping("/race/accounts/{id}")
  public String raceAccounts(@PathVariable("id") Long id)
      throws InterruptedException, BrokenBarrierException, TimeoutException {
    RACE.await(10, TimeUnit.SECONDS);
    String jpa = customers.findById(id).orElseThrow().getName();
    return jpa + names.find(id);
  }
}
