package com.querydoctor.sqlcommenter.spring.app;

import com.querydoctor.sqlcommenter.spring.SqlCommenterHandlerInterceptor;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

// The registration as the README writes it.
@Configuration
public class WebConfig implements WebMvcConfigurer {
  @Override
  public void addInterceptors(InterceptorRegistry registry) {
    registry.addInterceptor(new SqlCommenterHandlerInterceptor());
  }
}
