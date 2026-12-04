package com.querydoctor.sqlcommenter.mybatis;

/** Not final, with a getter: MyBatis subclasses it to load {@code customer} on first access. */
public class Purchase {
  private Long id;
  private String status;
  private Customer customer;

  public Long getId() {
    return id;
  }

  public void setId(Long id) {
    this.id = id;
  }

  public String getStatus() {
    return status;
  }

  public void setStatus(String status) {
    this.status = status;
  }

  public Customer getCustomer() {
    return customer;
  }

  public void setCustomer(Customer customer) {
    this.customer = customer;
  }
}
