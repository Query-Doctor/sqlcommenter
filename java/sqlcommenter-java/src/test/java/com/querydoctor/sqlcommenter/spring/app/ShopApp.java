package com.querydoctor.sqlcommenter.spring.app;

import com.querydoctor.sqlcommenter.mybatis.SqlCommenterInterceptor;
import com.querydoctor.sqlcommenter.spring.SqlCommenterHandlerInterceptor;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * A Spring Boot app with Spring MVC, Spring Data JPA and MyBatis, the handler interceptor
 * registered, and sqlcommenter-mybatis's interceptor for MyBatis.
 */
@SpringBootApplication
public class ShopApp {
  @Bean
  WebMvcConfigurer sqlCommenter() {
    return new WebMvcConfigurer() {
      @Override
      public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(new SqlCommenterHandlerInterceptor());
      }
    };
  }

  @Bean
  SqlCommenterInterceptor sqlCommenterMyBatis() {
    return new SqlCommenterInterceptor();
  }
}
