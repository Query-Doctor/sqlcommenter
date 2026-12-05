package com.querydoctor.sqlcommenter.mybatis;

import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.FILE;
import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.callSite;
import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.nextLine;
import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.readTags;
import static com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest.recorded;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/** mybatis-spring-boot-starter registers an Interceptor bean on its own. */
class SpringBootEndToEndTest {
  static final String FILE_HERE = FILE.replace("PostgresEndToEndTest", "SpringBootEndToEndTest");

  @Configuration
  @EnableAutoConfiguration
  static class App {
    @Bean
    SqlCommenterInterceptor sqlCommenterInterceptor() {
      return new SqlCommenterInterceptor();
    }

    @Bean
    CustomerService customerService(CustomerMapper customers) {
      return new CustomerService(customers);
    }
  }

  static ConfigurableApplicationContext context;
  static CustomerMapper mapper;
  static PlatformTransactionManager transactions;

  @BeforeAll
  static void start() throws SQLException {
    PostgresEndToEndTest.requirePostgres();
    PostgresEndToEndTest.createTables();
    context =
        new SpringApplicationBuilder(App.class)
            .web(WebApplicationType.NONE)
            .properties("spring.datasource.url=" + PostgresEndToEndTest.jdbcUrl())
            .run();
    mapper = context.getBean(CustomerMapper.class);
    transactions = context.getBean(PlatformTransactionManager.class);
  }

  @AfterAll
  static void stop() {
    if (context != null) context.close();
  }

  @BeforeEach
  void resetStatements() throws SQLException {
    try (Connection conn = DriverManager.getConnection(PostgresEndToEndTest.jdbcUrl());
        Statement st = conn.createStatement()) {
      st.execute("SELECT pg_stat_statements_reset()");
    }
  }

  /** The absolute path of a source file in this package and the line that holds {@code code}. */
  static String lineOf(String className, String code) throws IOException {
    Path source = Path.of(FILE).resolveSibling(className + ".java");
    List<String> lines = Files.readAllLines(source);
    for (int i = 0; i < lines.size(); i++) {
      if (lines.get(i).contains(code)) return source + ":" + (i + 1);
    }
    throw new AssertionError(code + " is not in " + source);
  }

  @Test
  void aMapperBeanTagsTheLineThatCalledIt() throws SQLException {
    int line = nextLine();
    assertEquals("a", mapper.findCustomer(1L).getName());

    Map<String, String> tags = readTags(recorded("select id, name from sqlc_customer"));
    assertEquals(FILE_HERE + ":" + line, callSite(tags));
    assertEquals("SpringBootEndToEndTest.aMapperBeanTagsTheLineThatCalledIt", tags.get("func_name"));
    assertEquals("mybatis", tags.get("db_driver"));
  }

  @Test
  void aTransactionalMethodTagsTheLineInsideIt() throws Exception {
    CustomerService service = context.getBean(CustomerService.class);
    assertEquals("a", service.nameInTransaction(1L));
    assertTrue(service.ranInTransaction(), "Spring opened no transaction");

    Map<String, String> tags = readTags(recorded("select id, name from sqlc_customer"));
    assertEquals(lineOf("CustomerService", "customers.findCustomer(id)"), callSite(tags));
    assertEquals("CustomerService.nameInTransaction", tags.get("func_name"));
  }

  @Test
  void aTransactionCallbackTagsTheLineInsideTheCallback() throws SQLException {
    int[] line = new int[1];
    boolean[] newTransaction = new boolean[1];
    String name =
        new TransactionTemplate(transactions)
            .execute(
                status -> {
                  newTransaction[0] = status.isNewTransaction();
                  line[0] = nextLine();
                  return mapper.findCustomer(1L).getName();
                });
    assertEquals("a", name);
    assertTrue(newTransaction[0], "Spring opened no transaction");

    Map<String, String> tags = readTags(recorded("select id, name from sqlc_customer"));
    assertEquals(FILE_HERE + ":" + line[0], callSite(tags));
    assertEquals("SpringBootEndToEndTest.aTransactionCallbackTagsTheLineInsideTheCallback", tags.get("func_name"));
  }

  @Test
  void aNestedTransactionOnASavepointTagsTheLineInsideIt() throws SQLException {
    TransactionTemplate nested = new TransactionTemplate(transactions);
    nested.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
    int[] line = new int[1];
    boolean[] onASavepoint = new boolean[1];
    new TransactionTemplate(transactions)
        .executeWithoutResult(
            outer ->
                nested.executeWithoutResult(
                    inner -> {
                      onASavepoint[0] = inner.hasSavepoint();
                      line[0] = nextLine();
                      mapper.findCustomer(1L);
                    }));

    assertTrue(onASavepoint[0], "Spring opened no savepoint");
    Map<String, String> tags = readTags(recorded("select id, name from sqlc_customer"));
    assertEquals(FILE_HERE + ":" + line[0], callSite(tags));
    assertEquals("SpringBootEndToEndTest.aNestedTransactionOnASavepointTagsTheLineInsideIt", tags.get("func_name"));
  }
}
