package com.querydoctor.sqlcommenter.mybatis;

import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.FILE;
import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.callSite;
import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.nextLine;
import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.readTags;
import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.recorded;
import static org.junit.jupiter.api.Assertions.assertEquals;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** mybatis-spring-boot-starter registers an Interceptor bean on its own. */
@EnabledIfEnvironmentVariable(named = "SQLCOMMENTER_PG", matches = ".+")
class SpringBootEndToEndTest {
  @Configuration
  @EnableAutoConfiguration
  static class App {
    @Bean
    SqlCommenterInterceptor sqlCommenterInterceptor() {
      return new SqlCommenterInterceptor();
    }
  }

  @Test
  void aMapperBeanTagsTheLineThatCalledIt() throws SQLException {
    PostgresEndToEndTest.createTables();
    try (ConfigurableApplicationContext context =
        new SpringApplicationBuilder(App.class)
            .web(WebApplicationType.NONE)
            .properties("spring.datasource.url=" + PostgresEndToEndTest.jdbcUrl())
            .run()) {
      CustomerMapper mapper = context.getBean(CustomerMapper.class);
      try (Connection conn = DriverManager.getConnection(PostgresEndToEndTest.jdbcUrl());
          Statement st = conn.createStatement()) {
        st.execute("SELECT pg_stat_statements_reset()");
      }
      int line = nextLine();
      assertEquals("a", mapper.findCustomer(1L).getName());

      Map<String, String> tags = readTags(recorded("select id, name from sqlc_customer"));
      assertEquals(FILE.replace("PostgresEndToEndTest", "SpringBootEndToEndTest") + ":" + line, callSite(tags));
      assertEquals("SpringBootEndToEndTest.aMapperBeanTagsTheLineThatCalledIt", tags.get("func_name"));
      assertEquals("mybatis", tags.get("db_driver"));
    }
  }
}
