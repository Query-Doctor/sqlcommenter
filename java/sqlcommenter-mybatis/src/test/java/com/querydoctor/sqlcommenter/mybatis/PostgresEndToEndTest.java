package com.querydoctor.sqlcommenter.mybatis;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.IOException;
import java.io.InputStream;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.apache.ibatis.mapping.Environment;
import org.apache.ibatis.session.ExecutorType;
import org.apache.ibatis.session.SqlSession;
import org.apache.ibatis.session.SqlSessionFactory;
import org.apache.ibatis.session.SqlSessionFactoryBuilder;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.context.request.RequestContextHolder;

/**
 * End to end: the comment reaches Postgres and Query Doctor reads the call site from it.
 *
 * <p>Needs a Postgres with pg_stat_statements loaded, named in SQLCOMMENTER_PG as
 * {@code user:password@host:port/db}; without it these tests are skipped, unless
 * SQLCOMMENTER_REQUIRE_PG is set, as CI sets it, and then they fail.
 */
class PostgresEndToEndTest {
  static final String FILE =
      SourcePathsTest.moduleFile("src/test/java/com/querydoctor/sqlcommenter/mybatis/PostgresEndToEndTest.java");

  static SqlSessionFactory factory;

  /** Skips the calling test class without a database, or fails it when CI requires one. */
  static void requirePostgres() {
    String pg = System.getenv("SQLCOMMENTER_PG");
    if (pg != null && !pg.isEmpty()) return;
    if (System.getenv("SQLCOMMENTER_REQUIRE_PG") != null) {
      fail("SQLCOMMENTER_REQUIRE_PG is set but SQLCOMMENTER_PG names no database");
    }
    assumeTrue(false, "SQLCOMMENTER_PG is not set");
  }

  static String jdbcUrl() {
    Matcher m = Pattern.compile("(.+):(.+)@(.+)").matcher(System.getenv("SQLCOMMENTER_PG"));
    assertTrue(m.matches());
    return "jdbc:postgresql://" + m.group(3) + "?user=" + m.group(1) + "&password=" + m.group(2);
  }

  /** Creates and fills the two tables, outside MyBatis. */
  static void createTables() throws SQLException {
    try (Connection conn = DriverManager.getConnection(jdbcUrl());
        Statement st = conn.createStatement()) {
      st.execute("DROP TABLE IF EXISTS sqlc_purchase, sqlc_customer");
      st.execute("CREATE TABLE sqlc_customer (id bigserial PRIMARY KEY, name text)");
      st.execute("CREATE TABLE sqlc_purchase (id bigint PRIMARY KEY, status text, customer_id bigint)");
      st.execute("INSERT INTO sqlc_customer (name) VALUES ('a')");
      st.execute("INSERT INTO sqlc_purchase VALUES (1, 'open', 1)");
      st.execute(
          "CREATE OR REPLACE FUNCTION sqlc_customer_name(bigint) RETURNS text"
              + " LANGUAGE sql AS 'select name from sqlc_customer where id = $1'");
    }
  }

  @BeforeAll
  static void start() throws SQLException, IOException {
    requirePostgres();
    createTables();
    factory = newFactory(jdbcUrl());
  }

  /** A factory built from mybatis-config.xml, with its own connection pool. */
  static SqlSessionFactory newFactory(String url) throws IOException {
    Properties properties = new Properties();
    properties.setProperty("url", url);
    try (InputStream config =
        PostgresEndToEndTest.class.getResourceAsStream("mybatis-config.xml")) {
      return new SqlSessionFactoryBuilder().build(config, properties);
    }
  }

  /** Every statement {@code factory} sends from now on is also recorded in {@code sent}. */
  static void record(SqlSessionFactory factory, SentSql sent) {
    Environment environment = factory.getConfiguration().getEnvironment();
    factory
        .getConfiguration()
        .setEnvironment(
            new Environment(
                environment.getId(),
                environment.getTransactionFactory(),
                sent.wrap(environment.getDataSource())));
  }

  // The tests that only read use autocommit sessions: inside an open transaction Postgres keeps
  // a finished select's portal until the next statement, and pg_stat_statements records the
  // statement only when the portal is dropped.
  @BeforeEach
  void resetStatements() throws SQLException {
    // queryid ignores the comment, so without a reset an entry from an earlier test keeps
    // the text it was first stored with.
    try (Connection conn = DriverManager.getConnection(jdbcUrl());
        Statement st = conn.createStatement()) {
      st.execute("SELECT pg_stat_statements_reset()");
    }
  }

  /** The one statement pg_stat_statements stored that starts with {@code prefix}. */
  static String recorded(String prefix) throws SQLException {
    List<String> texts = new ArrayList<>();
    try (Connection conn = DriverManager.getConnection(jdbcUrl());
        PreparedStatement st =
            conn.prepareStatement("SELECT query FROM pg_stat_statements WHERE query ILIKE ? || '%'")) {
      st.setString(1, prefix);
      try (ResultSet rs = st.executeQuery()) {
        while (rs.next()) texts.add(rs.getString(1));
      }
    }
    assertEquals(1, texts.size(), texts.toString());
    return texts.get(0);
  }

  /** Query Doctor's reading of a trailing SQLCommenter comment (core/src/sql/analyzer.ts). */
  static Map<String, String> readTags(String query) {
    String end = query.strip();
    if (end.endsWith(";")) end = end.substring(0, end.length() - 1).strip();
    assertTrue(end.endsWith("*/"), query);
    String body = end.substring(end.lastIndexOf("/*") + 2, end.length() - 2).strip();
    Map<String, String> tags = new HashMap<>();
    for (String pair : body.split(",")) {
      String[] kv = pair.split("=");
      String value = kv[1];
      if (value.startsWith("'")) value = value.substring(1);
      if (value.endsWith("'")) value = value.substring(0, value.length() - 1);
      tags.put(kv[0].strip(), decode(value.replace("\\'", "'")));
    }
    return tags;
  }

  // decodeURIComponent, which unlike URLDecoder leaves `+` alone.
  static String decode(String s) {
    return URLDecoder.decode(s.replace("+", "%2B"), StandardCharsets.UTF_8);
  }

  /** Query Doctor's callerPath plus the line it strips off. */
  static String callSite(Map<String, String> tags) {
    return tags.get("file").split(";")[0].strip();
  }

  static int nextLine() {
    return StackWalker.getInstance().walk(s -> s.skip(1).findFirst()).orElseThrow().getLineNumber() + 1;
  }

  @Test
  void aSqlSessionSelectTagsTheCallSite() throws SQLException {
    try (SqlSession session = factory.openSession(true)) {
      int line = nextLine();
      Customer customer = session.selectOne("com.querydoctor.sqlcommenter.mybatis.PurchaseMapper.findCustomer", 1L);
      assertEquals("a", customer.getName());

      Map<String, String> tags = readTags(recorded("select id, name from sqlc_customer"));
      assertEquals(FILE + ":" + line, callSite(tags));
      assertEquals("PostgresEndToEndTest.aSqlSessionSelectTagsTheCallSite", tags.get("func_name"));
      assertEquals("mybatis", tags.get("db_driver"));
    }
  }

  @Test
  void aStatementInASpringRequestCarriesTheRouteAndMethod() throws SQLException {
    RequestContextHolder.setRequestAttributes(
        new RequestTagsTest.FakeRequestAttributes(
            Map.of(RequestTagsTest.ATTRIBUTE, Map.of("route", "/customers/{id}", "method", "GET"))));
    try (SqlSession session = factory.openSession(true)) {
      int line = nextLine();
      session.selectOne("com.querydoctor.sqlcommenter.mybatis.PurchaseMapper.findCustomer", 1L);

      String text = recorded("select id, name from sqlc_customer");
      System.out.println("request statement stored as: " + text);
      Map<String, String> tags = readTags(text);
      assertEquals("/customers/{id}", tags.get("route"));
      assertEquals("GET", tags.get("method"));
      assertEquals(FILE + ":" + line, callSite(tags));
    } finally {
      RequestContextHolder.resetRequestAttributes();
    }
  }

  @Test
  void aMapperMethodTagsTheLineThatCalledIt() throws SQLException {
    try (SqlSession session = factory.openSession(true)) {
      PurchaseMapper mapper = session.getMapper(PurchaseMapper.class);
      int line = nextLine();
      Purchase purchase = mapper.findById(1L);
      assertEquals("open", purchase.getStatus());

      Map<String, String> tags = readTags(recorded("select id, status, customer_id from sqlc_purchase"));
      assertEquals(FILE + ":" + line, callSite(tags));
      assertEquals("PostgresEndToEndTest.aMapperMethodTagsTheLineThatCalledIt", tags.get("func_name"));
    }
  }

  @Test
  void aLazyLoadTagsTheLineThatTouchedTheAssociation() throws SQLException {
    try (SqlSession session = factory.openSession(true)) {
      Purchase purchase = session.getMapper(PurchaseMapper.class).findById(1L);
      System.out.println("lazy proxy class: " + purchase.getClass().getName());
      int line = nextLine();
      Customer customer = purchase.getCustomer();
      assertNotNull(customer);
      assertEquals("a", customer.getName());

      String text = recorded("select id, name from sqlc_customer");
      System.out.println("lazy load stored as: " + text);
      Map<String, String> tags = readTags(text);
      assertEquals(FILE + ":" + line, callSite(tags));
      assertEquals("PostgresEndToEndTest.aLazyLoadTagsTheLineThatTouchedTheAssociation", tags.get("func_name"));
    }
  }

  @Test
  void rawSqlThroughStatementTypeStatementTagsTheCallSite() throws SQLException {
    try (SqlSession session = factory.openSession(true)) {
      PurchaseMapper mapper = session.getMapper(PurchaseMapper.class);
      int line = nextLine();
      assertEquals(1, mapper.countFrom("sqlc_purchase"));

      assertEquals(FILE + ":" + line, callSite(readTags(recorded("select count(*) from sqlc_purchase"))));
    }
  }

  /**
   * pgjdbc rewrites a JDBC escape call into a select and drops what follows the closing brace,
   * comment included. The call still runs; this pins that it arrives untagged.
   */
  @Test
  void aJdbcEscapeCallRunsButLosesTheTag() throws SQLException {
    try (SqlSession session = factory.openSession(true)) {
      assertEquals("a", session.getMapper(PurchaseMapper.class).customerName(1L));

      assertEquals("select * from sqlc_customer_name($1) as result", recorded("select * from sqlc_customer_name"));
    }
  }

  /**
   * With {@code useGeneratedKeys}, MyBatis asks the driver for the keys and pgjdbc appends a
   * RETURNING clause after the comment. Query Doctor reads a comment followed only by RETURNING;
   * a reader that takes only a comment ending the statement does not.
   */
  @Test
  void anInsertReturningGeneratedKeysGetsTheTagBeforeTheDriversReturning() throws SQLException {
    try (SqlSession session = factory.openSession()) {
      PurchaseMapper mapper = session.getMapper(PurchaseMapper.class);
      Customer customer = new Customer();
      customer.setName("b");
      int line = nextLine();
      mapper.insertCustomer(customer);
      Customer named = new Customer();
      named.setName("c");
      mapper.insertCustomerReturningId(named);
      session.rollback();
      assertNotNull(customer.getId());
      assertNotNull(named.getId());

      String tag =
          "/*db_driver='mybatis',file='"
              + Comments.encodeUriComponent(FILE + ":" + line)
              + "',func_name='PostgresEndToEndTest.anInsertReturningGeneratedKeysGetsTheTagBeforeTheDriversReturning'*/";
      String tagNext = tag.replace("%3A" + line, "%3A" + (line + 3));
      assertEquals(
          List.of(
              "insert into sqlc_customer (name) values ($1)" + tag + "\nRETURNING *",
              "insert into sqlc_customer (id, name) values (default, $1)" + tagNext + "\nRETURNING \"id\""),
          recordedAll("insert into sqlc_customer"));
    }
  }

  /**
   * Under {@code ExecutorType.REUSE} a session keeps one JDBC statement per SQL text and reuses
   * it, so a second call site sends the statement the first one prepared, comment included.
   */
  @Test
  void aReusedStatementKeepsTheLineThatPreparedIt() throws SQLException {
    try (SqlSession session = factory.openSession(ExecutorType.REUSE, true)) {
      PurchaseMapper mapper = session.getMapper(PurchaseMapper.class);
      int first = nextLine();
      mapper.findCustomer(1L);
      resetStatements();
      mapper.findCustomer(2L);

      assertEquals(FILE + ":" + first, callSite(readTags(recorded("select id, name from sqlc_customer"))));
    }
  }

  /** Every statement pg_stat_statements stored that starts with {@code prefix}, shortest first. */
  static List<String> recordedAll(String prefix) throws SQLException {
    List<String> texts = new ArrayList<>();
    try (Connection conn = DriverManager.getConnection(jdbcUrl());
        PreparedStatement st =
            conn.prepareStatement("SELECT query FROM pg_stat_statements WHERE query ILIKE ? || '%' ORDER BY length(query)")) {
      st.setString(1, prefix);
      try (ResultSet rs = st.executeQuery()) {
        while (rs.next()) texts.add(rs.getString(1));
      }
    }
    return texts;
  }

  /** Removes the purchases a test inserted, outside MyBatis. */
  static void deletePurchasesAbove(long id) throws SQLException {
    try (Connection conn = DriverManager.getConnection(jdbcUrl());
        PreparedStatement st = conn.prepareStatement("DELETE FROM sqlc_purchase WHERE id > ?")) {
      st.setLong(1, id);
      st.executeUpdate();
    }
  }

  @Test
  void statementsBetweenBeginAndCommitTagTheirOwnLines() throws SQLException {
    int update;
    int select;
    try (SqlSession session = factory.openSession(false)) {
      PurchaseMapper mapper = session.getMapper(PurchaseMapper.class);
      update = nextLine();
      mapper.renameCustomer(1L, "a");
      select = nextLine();
      assertEquals("open", mapper.findById(1L).getStatus());
      session.commit();
    }

    String func = "PostgresEndToEndTest.statementsBetweenBeginAndCommitTagTheirOwnLines";
    Map<String, String> updated = readTags(recorded("update sqlc_customer set name"));
    assertEquals(FILE + ":" + update, callSite(updated));
    assertEquals(func, updated.get("func_name"));
    Map<String, String> selected = readTags(recorded("select id, status, customer_id from sqlc_purchase"));
    assertEquals(FILE + ":" + select, callSite(selected));
    assertEquals(func, selected.get("func_name"));
  }

  /**
   * {@code ExecutorType.BATCH} holds writes until the commit. MyBatis prepares the statement when
   * the mapper is called, so the comment names that line, not the commit.
   */
  @Test
  void aBatchedInsertFlushedAtCommitTagsTheInsertNotTheCommit() throws SQLException {
    try (SqlSession session = factory.openSession(ExecutorType.BATCH, false)) {
      PurchaseMapper mapper = session.getMapper(PurchaseMapper.class);
      int line = nextLine();
      mapper.insertPurchase(100L, "batched");
      assertEquals(List.of(), recordedAll("insert into sqlc_purchase"), "the insert ran before the commit");
      session.commit();

      Map<String, String> tags = readTags(recorded("insert into sqlc_purchase"));
      assertEquals(FILE + ":" + line, callSite(tags));
      assertEquals("PostgresEndToEndTest.aBatchedInsertFlushedAtCommitTagsTheInsertNotTheCommit", tags.get("func_name"));
    } finally {
      deletePurchasesAbove(1L);
    }
  }

  @Test
  void aQueryOnAThreadTheAppStartedTagsTheLineInsideTheTask() throws Exception {
    ExecutorService executor = Executors.newSingleThreadExecutor();
    try {
      int line =
          executor
              .submit(
                  () -> {
                    try (SqlSession session = factory.openSession(true)) {
                      int next = nextLine();
                      session.getMapper(PurchaseMapper.class).findCustomer(1L);
                      return next;
                    }
                  })
              .get();

      Map<String, String> tags = readTags(recorded("select id, name from sqlc_customer"));
      assertEquals(FILE + ":" + line, callSite(tags));
      // A lambda is named after the method that holds it (SPEC.md section 2.2).
      assertEquals("PostgresEndToEndTest.aQueryOnAThreadTheAppStartedTagsTheLineInsideTheTask", tags.get("func_name"));
    } finally {
      executor.shutdown();
    }
  }

  /**
   * A method reference handed to an executor leaves no frame of this class on the stack: only
   * the executor, the mapper's proxy and MyBatis. The statement then names no file, rather than a
   * library's.
   */
  @Test
  void aStatementWithNoAppFrameSendsNoFileAndNoFuncName() throws Exception {
    ExecutorService executor = Executors.newSingleThreadExecutor();
    try (SqlSession session = factory.openSession(true)) {
      assertEquals(1, executor.submit(session.getMapper(PurchaseMapper.class)::countPurchases).get());

      assertEquals(Map.of("db_driver", "mybatis"), readTags(recorded("select count(*) as purchases")));
    } finally {
      executor.shutdown();
    }
  }

  @Test
  void aStatementEndingInASemicolonKeepsTheCommentBeforeIt() throws SQLException {
    try (SqlSession session = factory.openSession(true)) {
      int line = nextLine();
      assertEquals("a", session.getMapper(PurchaseMapper.class).nameEndingInSemicolon(1L));

      Map<String, String> tags = readTags(recorded("select name as ends_in_semicolon"));
      assertEquals(FILE + ":" + line, callSite(tags));
      assertEquals("PostgresEndToEndTest.aStatementEndingInASemicolonKeepsTheCommentBeforeIt", tags.get("func_name"));
    }
  }

  @Test
  void aStatementAlreadyEndingInACommentIsSentUnchanged() throws SQLException {
    try (SqlSession session = factory.openSession(true)) {
      assertEquals("a", session.getMapper(PurchaseMapper.class).nameEndingInComment(1L));

      assertEquals(
          "select name as ends_in_comment from sqlc_customer where id = $1 /* kept */",
          recorded("select name as ends_in_comment"));
    }
  }
}
