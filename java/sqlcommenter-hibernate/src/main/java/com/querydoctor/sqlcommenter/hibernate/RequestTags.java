package com.querydoctor.sqlcommenter.hibernate;

import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.web.context.request.RequestAttributes;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

/**
 * The tags sqlcommenter-spring's interceptor records for the Spring MVC request a statement runs
 * in, such as {@code route}, {@code method}, {@code controller} and {@code action}.
 *
 * <p>They travel as a {@code Map<String, String>} request attribute, so neither package depends on
 * the other. Before the interceptor has run, in a servlet filter for example, the request's
 * {@code method} is the only tag. spring-web is optional: without it, or outside a request, there
 * are none.
 */
final class RequestTags {
  private RequestTags() {}

  static final String ATTRIBUTE = "com.querydoctor.sqlcommenter.request_tags";

  private static final boolean SPRING_WEB = present("org.springframework.web.context.request.RequestContextHolder");

  private static final boolean SERVLET = SPRING_WEB && present("jakarta.servlet.http.HttpServletRequest");

  static Map<String, String> current() {
    return SPRING_WEB ? FromSpring.current() : Map.of();
  }

  private static boolean present(String className) {
    try {
      Class.forName(className, false, RequestTags.class.getClassLoader());
      return true;
    } catch (ClassNotFoundException | LinkageError e) {
      return false;
    }
  }

  // Every Spring type stays in here, so an app without spring-web never links one.
  private static final class FromSpring {
    static Map<String, String> current() {
      RequestAttributes attributes = RequestContextHolder.getRequestAttributes();
      if (attributes == null) return Map.of();
      Object value;
      try {
        value = attributes.getAttribute(ATTRIBUTE, RequestAttributes.SCOPE_REQUEST);
      } catch (IllegalStateException e) {
        // The request has completed: a thread that inherited it outlived it.
        return Map.of();
      }
      if (!(value instanceof Map<?, ?> map)) return SERVLET ? FromServlet.method(attributes) : Map.of();
      Map<String, String> tags = new LinkedHashMap<>();
      map.forEach(
          (k, v) -> {
            if (k instanceof String key && v instanceof String text) tags.put(key, text);
          });
      return tags;
    }
  }

  /**
   * The request's method alone, for a statement sent before Spring MVC picked a controller, or for
   * a request no controller method serves: the route is not known, and the URL is never sent.
   */
  private static final class FromServlet {
    static Map<String, String> method(RequestAttributes attributes) {
      if (!(attributes instanceof ServletRequestAttributes servlet)) return Map.of();
      String method = servlet.getRequest().getMethod();
      return method == null || method.isEmpty() ? Map.of() : Map.of("method", method);
    }
  }
}
