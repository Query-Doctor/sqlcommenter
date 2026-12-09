package com.querydoctor.sqlcommenter.spring.app;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Looks up a session on every request, through Hibernate and MyBatis, before Spring MVC picks a
 * controller, as an authentication filter does.
 */
@Component
public class SessionLookupFilter extends OncePerRequestFilter {
  private final CustomerRepository customers;
  private final CustomerNameMapper names;

  public SessionLookupFilter(CustomerRepository customers, CustomerNameMapper names) {
    this.customers = customers;
    this.names = names;
  }

  @Override
  protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
      throws ServletException, IOException {
    customers.countSessions();
    names.countSessions();
    chain.doFilter(request, response);
  }
}
