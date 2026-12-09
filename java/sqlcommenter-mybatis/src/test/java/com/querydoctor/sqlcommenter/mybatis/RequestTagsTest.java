package com.querydoctor.sqlcommenter.mybatis;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.apache.ibatis.executor.statement.StatementHandler;
import org.apache.ibatis.plugin.Interceptor;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.context.request.RequestAttributes;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

class RequestTagsTest {
  static final String ATTRIBUTE = "com.querydoctor.sqlcommenter.request_tags";

  @AfterEach
  void clearRequest() {
    RequestContextHolder.resetRequestAttributes();
  }

  /** The SQL that reaches the connection when a handler prepares {@code select 1}. */
  static String sentThrough(Interceptor interceptor) throws SQLException {
    ClassLoader loader = RequestTagsTest.class.getClassLoader();
    List<String> sent = new ArrayList<>();
    Connection connection =
        (Connection)
            Proxy.newProxyInstance(
                loader,
                new Class<?>[] {Connection.class},
                (proxy, method, args) -> {
                  if (args != null && args.length > 0 && args[0] instanceof String sql) sent.add(sql);
                  return null;
                });
    StatementHandler handler =
        (StatementHandler)
            Proxy.newProxyInstance(
                loader,
                new Class<?>[] {StatementHandler.class},
                (proxy, method, args) -> {
                  if (method.getName().equals("prepare")) {
                    ((Connection) args[0]).prepareStatement("select 1");
                  }
                  return null;
                });
    ((StatementHandler) interceptor.plugin(handler)).prepare(connection, null);
    assertEquals(1, sent.size(), sent.toString());
    return sent.get(0);
  }

  @Test
  void aStatementInARequestCarriesTheRequestTags() throws SQLException {
    RequestContextHolder.setRequestAttributes(
        new FakeRequestAttributes(
            Map.of(ATTRIBUTE, Map.of("route", "/orders/{id}", "controller", "Order"))));

    String sql = sentThrough(new SqlCommenterInterceptor());

    assertTrue(
        sql.matches(
            "select 1/\\*controller='Order',db_driver='mybatis',file='[^']+',"
                + "func_name='RequestTagsTest\\.sentThrough',"
                + "route='%2Forders%2F%7Bid%7D'\\*/"),
        sql);
  }

  @Test
  void requestTagsCannotReplaceTheCallSite() throws SQLException {
    RequestContextHolder.setRequestAttributes(
        new FakeRequestAttributes(
            Map.of(ATTRIBUTE, Map.of("db_driver", "x", "file", "x", "func_name", "x"))));

    String sql = sentThrough(new SqlCommenterInterceptor());

    assertTrue(sql.contains("db_driver='mybatis'"), sql);
    assertTrue(sql.contains("func_name='RequestTagsTest.sentThrough'"), sql);
    assertEquals(1, sql.split("file=").length - 1, sql);
  }

  // The attribute is a plain map an app can fill itself; an empty value in it is left out.
  @Test
  void anEmptyRequestTagIsLeftOut() throws SQLException {
    RequestContextHolder.setRequestAttributes(
        new FakeRequestAttributes(Map.of(ATTRIBUTE, Map.of("route", "", "controller", "", "method", "GET"))));

    String sql = sentThrough(new SqlCommenterInterceptor());

    assertTrue(sql.contains("method='GET'"), sql);
    assertFalse(sql.contains("route="), sql);
    assertFalse(sql.contains("controller="), sql);
  }

  @Test
  void outsideARequestThereAreNoRequestTags() {
    assertEquals(Map.of(), RequestTags.current());
  }

  @Test
  void aRequestWithoutTheAttributeHasNoRequestTags() {
    RequestContextHolder.setRequestAttributes(new FakeRequestAttributes(Map.of()));
    assertEquals(Map.of(), RequestTags.current());
  }

  /**
   * A servlet filter, such as a session lookup, runs before Spring MVC picks a controller, so the
   * interceptor has recorded nothing yet: the statement carries the method and no route.
   */
  @Test
  void aStatementBeforeTheControllerCarriesTheMethodAndNoRoute() throws SQLException {
    RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(request("POST")));

    String sql = sentThrough(new SqlCommenterInterceptor());

    assertTrue(sql.contains("method='POST'"), sql);
    assertFalse(sql.contains("route="), sql);
    assertEquals(Map.of("method", "POST"), RequestTags.current());
  }

  @Test
  void anAppWithSpringWebButNoServletApiStillGetsItsStatementsTagged() throws Exception {
    ClassLoader withoutServlet = new Refusing(getClass().getClassLoader(), "jakarta.servlet.");
    assertThrows(
        ClassNotFoundException.class,
        () -> withoutServlet.loadClass("jakarta.servlet.http.HttpServletRequest"));
    RequestContextHolder.setRequestAttributes(new FakeRequestAttributes(Map.of()));

    Interceptor interceptor =
        (Interceptor)
            withoutServlet
                .loadClass(SqlCommenterInterceptor.class.getName())
                .getDeclaredConstructor()
                .newInstance();

    assertTrue(sentThrough(interceptor).startsWith("select 1/*db_driver='mybatis'"));
  }

  /** An HTTP request with {@code method} and no attributes. */
  static HttpServletRequest request(String method) {
    return (HttpServletRequest)
        Proxy.newProxyInstance(
            RequestTagsTest.class.getClassLoader(),
            new Class<?>[] {HttpServletRequest.class},
            (proxy, m, args) -> m.getName().equals("getMethod") ? method : null);
  }

  @Test
  void anAppWithoutSpringWebStillGetsItsStatementsTagged() throws Exception {
    ClassLoader withoutSpringWeb = new WithoutSpringWeb(getClass().getClassLoader());
    assertThrows(
        ClassNotFoundException.class,
        () -> withoutSpringWeb.loadClass(RequestContextHolder.class.getName()));

    Interceptor interceptor =
        (Interceptor)
            withoutSpringWeb
                .loadClass(SqlCommenterInterceptor.class.getName())
                .getDeclaredConstructor()
                .newInstance();

    assertTrue(sentThrough(interceptor).startsWith("select 1/*db_driver='mybatis'"));
  }

  /** Refuses every class from spring-web. */
  static final class WithoutSpringWeb extends Refusing {
    WithoutSpringWeb(ClassLoader parent) {
      super(parent, "org.springframework.web.");
    }
  }

  /** Loads this package's classes itself and refuses every class under {@code refused}. */
  static class Refusing extends ClassLoader {
    private final String refused;

    Refusing(ClassLoader parent, String refused) {
      super(parent);
      this.refused = refused;
    }

    @Override
    protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
      synchronized (getClassLoadingLock(name)) {
        if (name.startsWith(refused)) throw new ClassNotFoundException(name);
        if (!name.startsWith(RequestTags.class.getPackageName() + ".")) {
          return super.loadClass(name, resolve);
        }
        Class<?> loaded = findLoadedClass(name);
        if (loaded != null) return loaded;
        try (InputStream in = getParent().getResourceAsStream(name.replace('.', '/') + ".class")) {
          if (in == null) throw new ClassNotFoundException(name);
          byte[] bytes = in.readAllBytes();
          return defineClass(name, bytes, 0, bytes.length);
        } catch (IOException e) {
          throw new ClassNotFoundException(name, e);
        }
      }
    }
  }

  /** Request-scoped attributes only, which is all RequestTags reads. */
  static final class FakeRequestAttributes implements RequestAttributes {
    private final Map<String, Object> attributes;

    FakeRequestAttributes(Map<String, Object> attributes) {
      this.attributes = new HashMap<>(attributes);
    }

    @Override
    public Object getAttribute(String name, int scope) {
      return scope == SCOPE_REQUEST ? attributes.get(name) : null;
    }

    @Override
    public void setAttribute(String name, Object value, int scope) {
      attributes.put(name, value);
    }

    @Override
    public void removeAttribute(String name, int scope) {
      attributes.remove(name);
    }

    @Override
    public String[] getAttributeNames(int scope) {
      return attributes.keySet().toArray(String[]::new);
    }

    @Override
    public void registerDestructionCallback(String name, Runnable callback, int scope) {}

    @Override
    public Object resolveReference(String key) {
      return null;
    }

    @Override
    public String getSessionId() {
      return "";
    }

    @Override
    public Object getSessionMutex() {
      return this;
    }
  }
}
