package com.querydoctor.sqlcommenter.hibernate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.Proxy;
import java.util.HashMap;
import java.util.Map;
import org.hibernate.resource.jdbc.spi.StatementInspector;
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

  @Test
  void aStatementInARequestCarriesTheRequestTags() {
    RequestContextHolder.setRequestAttributes(
        new FakeRequestAttributes(
            Map.of(ATTRIBUTE, Map.of("route", "/orders/{id}", "controller", "Order"))));

    String sql = new SqlCommenterStatementInspector().inspect("select 1");

    assertTrue(
        sql.matches(
            "select 1/\\*controller='Order',db_driver='hibernate',file='[^']+',"
                + "func_name='RequestTagsTest\\.aStatementInARequestCarriesTheRequestTags',"
                + "route='%2Forders%2F%7Bid%7D'\\*/"),
        sql);
  }

  @Test
  void requestTagsCannotReplaceTheCallSite() {
    RequestContextHolder.setRequestAttributes(
        new FakeRequestAttributes(
            Map.of(ATTRIBUTE, Map.of("db_driver", "x", "file", "x", "func_name", "x"))));

    String sql = new SqlCommenterStatementInspector().inspect("select 1");

    assertTrue(sql.contains("db_driver='hibernate'"), sql);
    assertTrue(sql.contains("func_name='RequestTagsTest.requestTagsCannotReplaceTheCallSite'"), sql);
    assertEquals(1, sql.split("file=").length - 1, sql);
  }

  // The attribute is a plain map an app can fill itself; an empty value in it is left out.
  @Test
  void anEmptyRequestTagIsLeftOut() {
    RequestContextHolder.setRequestAttributes(
        new FakeRequestAttributes(Map.of(ATTRIBUTE, Map.of("route", "", "controller", "", "method", "GET"))));

    String sql = new SqlCommenterStatementInspector().inspect("select 1");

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
  void aStatementBeforeTheControllerCarriesTheMethodAndNoRoute() {
    RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(request("POST")));

    String sql = new SqlCommenterStatementInspector().inspect("select 1");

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

    StatementInspector inspector =
        (StatementInspector)
            withoutServlet
                .loadClass(SqlCommenterStatementInspector.class.getName())
                .getDeclaredConstructor()
                .newInstance();

    assertTrue(inspector.inspect("select 1").startsWith("select 1/*db_driver='hibernate'"));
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

    StatementInspector inspector =
        (StatementInspector)
            withoutSpringWeb
                .loadClass(SqlCommenterStatementInspector.class.getName())
                .getDeclaredConstructor()
                .newInstance();

    assertTrue(inspector.inspect("select 1").startsWith("select 1/*db_driver='hibernate'"));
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
