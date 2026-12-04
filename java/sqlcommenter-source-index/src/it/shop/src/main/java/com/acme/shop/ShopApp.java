package com.acme.shop;

import com.querydoctor.sqlcommenter.hibernate.SqlCommenterStatementInspector;
import com.querydoctor.sqlcommenter.mybatis.SqlCommenterInterceptor;
import jakarta.persistence.EntityManagerFactory;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.apache.ibatis.datasource.unpooled.UnpooledDataSource;
import org.apache.ibatis.mapping.Environment;
import org.apache.ibatis.session.Configuration;
import org.apache.ibatis.session.SqlSessionFactory;
import org.apache.ibatis.session.SqlSessionFactoryBuilder;
import org.apache.ibatis.transaction.jdbc.JdbcTransactionFactory;

/**
 * Runs one Hibernate and one MyBatis query, then prints the tags Postgres stored for each, read
 * the way Query Doctor reads them: {@code hibernate file=...}, one line per tag.
 *
 * <p>Takes Postgres from SQLCOMMENTER_PG, {@code user:password@host:port/db}.
 */
public class ShopApp {
  public static void main(String[] args) throws Exception {
    Matcher pg = Pattern.compile("(.+):(.+)@(.+)").matcher(System.getenv("SQLCOMMENTER_PG"));
    if (!pg.matches()) throw new IllegalArgumentException("SQLCOMMENTER_PG is user:password@host:port/db");
    String url = "jdbc:postgresql://" + pg.group(3) + "?user=" + pg.group(1) + "&password=" + pg.group(2);

    try (Connection conn = DriverManager.getConnection(url);
        Statement st = conn.createStatement()) {
      st.execute("DROP TABLE IF EXISTS shop_customer, shop_purchase");
      st.execute("CREATE TABLE shop_customer (id bigint PRIMARY KEY, name text)");
      st.execute("CREATE TABLE shop_purchase (id bigint PRIMARY KEY, status text)");
      st.execute("INSERT INTO shop_customer VALUES (1, 'a')");
      st.execute("INSERT INTO shop_purchase VALUES (1, 'open')");
      st.execute("SELECT pg_stat_statements_reset()");
    }

    EntityManagerFactory hibernate =
        new org.hibernate.cfg.Configuration()
            .addAnnotatedClass(Customer.class)
            .setProperty("hibernate.connection.url", url)
            .setProperty("hibernate.session_factory.statement_inspector", SqlCommenterStatementInspector.class.getName())
            .buildSessionFactory();
    Configuration configuration =
        new Configuration(
            new Environment("shop", new JdbcTransactionFactory(), new UnpooledDataSource("org.postgresql.Driver", url, null)));
    configuration.addMapper(PurchaseMapper.class);
    configuration.addInterceptor(new SqlCommenterInterceptor());
    SqlSessionFactory mybatis = new SqlSessionFactoryBuilder().build(configuration);

    OrderService orders = new OrderService(hibernate, mybatis);
    orders.findCustomer(1);
    orders.countOpenPurchases();
    hibernate.close();

    try (Connection conn = DriverManager.getConnection(url);
        Statement st = conn.createStatement();
        ResultSet rs =
            st.executeQuery(
                "SELECT query FROM pg_stat_statements WHERE query ~* '^select .* from shop_(customer|purchase) '")) {
      while (rs.next()) {
        String query = rs.getString(1);
        System.out.println("stored: " + query);
        Map<String, String> tags = readTags(query);
        for (Map.Entry<String, String> tag : tags.entrySet()) {
          if (!tag.getKey().equals("db_driver")) {
            System.out.println(tags.get("db_driver") + " " + tag.getKey() + "=" + tag.getValue());
          }
        }
      }
    }
  }

  /** SPEC.md section 3: the last comment, split on `,` then `=`, unquoted, unescaped, decoded. */
  static Map<String, String> readTags(String query) {
    String end = query.strip();
    if (end.endsWith(";")) end = end.substring(0, end.length() - 1).strip();
    Map<String, String> tags = new TreeMap<>();
    if (!end.endsWith("*/")) return tags;
    for (String pair : end.substring(end.lastIndexOf("/*") + 2, end.length() - 2).split(",")) {
      String[] kv = pair.split("=", 2);
      if (kv.length < 2) continue;
      String value = kv[1];
      if (value.startsWith("'")) value = value.substring(1);
      if (value.endsWith("'")) value = value.substring(0, value.length() - 1);
      // decodeURIComponent leaves `+` alone; URLDecoder would turn it into a space.
      value = URLDecoder.decode(value.replace("\\'", "'").replace("+", "%2B"), StandardCharsets.UTF_8);
      tags.put(kv[0], value);
    }
    return tags;
  }
}
