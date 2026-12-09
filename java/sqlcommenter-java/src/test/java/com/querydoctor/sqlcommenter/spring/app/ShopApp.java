package com.querydoctor.sqlcommenter.spring.app;

import com.querydoctor.sqlcommenter.mybatis.SqlCommenterInterceptor;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;

/**
 * A Spring Boot app with Spring MVC, Spring Data JPA and MyBatis, the handler interceptor
 * registered by {@link WebConfig}, and sqlcommenter-mybatis's interceptor for MyBatis.
 */
@SpringBootApplication
public class ShopApp {
  @Bean
  SqlCommenterInterceptor sqlCommenterMyBatis() {
    return new SqlCommenterInterceptor();
  }
}
