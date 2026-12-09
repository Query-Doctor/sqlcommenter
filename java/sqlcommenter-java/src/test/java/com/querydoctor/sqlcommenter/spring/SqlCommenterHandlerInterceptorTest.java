package com.querydoctor.sqlcommenter.spring;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.SpanContext;
import io.opentelemetry.api.trace.TraceFlags;
import io.opentelemetry.api.trace.TraceState;
import io.opentelemetry.context.Scope;
import jakarta.servlet.http.MappingMatch;
import java.io.IOException;
import java.io.InputStream;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletMapping;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.HandlerMapping;

class SqlCommenterHandlerInterceptorTest {
  static final String TRACE_ID = "9a4589fe88dd0fc911ff2233ffee7899";
  static final String SPAN_ID = "11fa8b00dd11eeff";

  static class OrderController {
    public String show() {
      return "";
    }
  }

  final MockHttpServletRequest request = new MockHttpServletRequest("GET", "/orders/42");

  HandlerMethod show() throws NoSuchMethodException {
    return new HandlerMethod(new OrderController(), "show");
  }

  @SuppressWarnings("unchecked")
  Map<String, String> recorded() {
    return (Map<String, String>) request.getAttribute("com.querydoctor.sqlcommenter.request_tags");
  }

  boolean preHandle(HandlerInterceptor interceptor, Object handler) throws Exception {
    return interceptor.preHandle(request, new MockHttpServletResponse(), handler);
  }

  @Test
  void theAttributeNameIsTheOneTheOrmPackagesRead() {
    assertEquals(
        "com.querydoctor.sqlcommenter.request_tags",
        SqlCommenterHandlerInterceptor.REQUEST_TAGS_ATTRIBUTE);
  }

  @Test
  void aControllerMethodRecordsItsControllerActionRouteAndMethod() throws Exception {
    request.setAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE, "/orders/{id}");

    assertTrue(preHandle(new SqlCommenterHandlerInterceptor(), show()));

    assertEquals(
        Map.of(
            "framework", "spring",
            "controller", "Order",
            "action", "show",
            "method", "GET",
            "route", "/orders/{id}"),
        recorded());
  }

  @Test
  void theRouteStartsWithTheContextPath() throws Exception {
    request.setContextPath("/shop");
    request.setAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE, "/orders/{id}");

    preHandle(new SqlCommenterHandlerInterceptor(), show());

    assertEquals("/shop/orders/{id}", recorded().get("route"));
  }

  @Test
  void theRouteStartsWithTheServletPathOfAServletMappedUnderAPath() throws Exception {
    request.setContextPath("/shop");
    request.setServletPath("/mvc");
    request.setHttpServletMapping(new MockHttpServletMapping("orders/42", "/mvc/*", "dispatcher", MappingMatch.PATH));
    request.setAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE, "/orders/{id}");

    preHandle(new SqlCommenterHandlerInterceptor(), show());

    assertEquals("/shop/mvc/orders/{id}", recorded().get("route"));
  }

  // Mapped at `/`, the servlet path is the whole request path, which must never reach the route.
  @Test
  void theRouteLeavesOutTheServletPathOfTheDefaultServlet() throws Exception {
    request.setServletPath("/orders/42");
    request.setHttpServletMapping(new MockHttpServletMapping("", "/", "dispatcher", MappingMatch.DEFAULT));
    request.setAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE, "/orders/{id}");

    preHandle(new SqlCommenterHandlerInterceptor(), show());

    assertEquals("/orders/{id}", recorded().get("route"));
  }

  @Test
  void aMappingWithoutAPatternRecordsNoRoute() throws Exception {
    preHandle(new SqlCommenterHandlerInterceptor(), show());

    assertEquals(Map.of("framework", "spring", "controller", "Order", "action", "show", "method", "GET"),
        recorded());
  }

  static class Controller {
    public String index() {
      return "";
    }
  }

  // Removing `Controller` from the name leaves nothing, which is not sent as controller=''.
  @Test
  void aControllerNamedControllerRecordsNoController() throws Exception {
    preHandle(new SqlCommenterHandlerInterceptor(), new HandlerMethod(new Controller(), "index"));

    assertEquals(Map.of("framework", "spring", "action", "index", "method", "GET"), recorded());
  }

  @Test
  void aHandlerThatIsNotAControllerMethodRecordsNothing() throws Exception {
    assertTrue(preHandle(new SqlCommenterHandlerInterceptor(), new Object()));

    assertNull(recorded());
  }

  @Test
  void aSampledSpanAddsTraceparentAndTracestate() throws Exception {
    TraceState state = TraceState.builder().put("rojo", "00f067aa0ba902b7").put("congo", "t61rcWkgMzE").build();
    SpanContext span = SpanContext.create(TRACE_ID, SPAN_ID, TraceFlags.getSampled(), state);
    try (Scope ignored = Span.wrap(span).makeCurrent()) {
      preHandle(new SqlCommenterHandlerInterceptor(), show());
    }

    assertEquals("00-" + TRACE_ID + "-" + SPAN_ID + "-01", recorded().get("traceparent"));
    assertEquals("congo=t61rcWkgMzE,rojo=00f067aa0ba902b7", recorded().get("tracestate"));
  }

  @Test
  void anUnsampledSpanAddsNoTraceparent() throws Exception {
    SpanContext span = SpanContext.create(TRACE_ID, SPAN_ID, TraceFlags.getDefault(), TraceState.getDefault());
    try (Scope ignored = Span.wrap(span).makeCurrent()) {
      preHandle(new SqlCommenterHandlerInterceptor(), show());
    }

    assertNull(recorded().get("traceparent"));
    assertNull(recorded().get("tracestate"));
  }

  @Test
  void anAppWithoutOpenTelemetryStillRecordsTheRequest() throws Exception {
    ClassLoader withoutOpenTelemetry = new WithoutOpenTelemetry(getClass().getClassLoader());
    assertThrows(ClassNotFoundException.class, () -> withoutOpenTelemetry.loadClass(Span.class.getName()));
    HandlerInterceptor interceptor =
        (HandlerInterceptor)
            withoutOpenTelemetry
                .loadClass(SqlCommenterHandlerInterceptor.class.getName())
                .getDeclaredConstructor()
                .newInstance();

    preHandle(interceptor, show());

    assertEquals(Map.of("framework", "spring", "controller", "Order", "action", "show", "method", "GET"),
        recorded());
  }

  /** Loads this package's classes itself and refuses every OpenTelemetry class. */
  static final class WithoutOpenTelemetry extends ClassLoader {
    WithoutOpenTelemetry(ClassLoader parent) {
      super(parent);
    }

    @Override
    protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
      synchronized (getClassLoadingLock(name)) {
        if (name.startsWith("io.opentelemetry.")) throw new ClassNotFoundException(name);
        if (!name.startsWith(SqlCommenterHandlerInterceptor.class.getPackageName() + ".")) {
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
}
