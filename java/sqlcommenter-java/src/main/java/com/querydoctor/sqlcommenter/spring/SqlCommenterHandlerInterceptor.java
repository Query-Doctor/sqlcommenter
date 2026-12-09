package com.querydoctor.sqlcommenter.spring;

import jakarta.servlet.http.HttpServletMapping;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.MappingMatch;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.HandlerMapping;

/**
 * Records which controller method and route a Spring MVC request reached, for sqlcommenter-hibernate
 * and sqlcommenter-mybatis to add to every statement the request runs.
 *
 * <p>Register it with {@code InterceptorRegistry.addInterceptor} in a {@code WebMvcConfigurer}. A
 * {@code GET} request to {@code OrderController.show} mapped at {@code /orders/{id}} records
 * {@code action='show'}, {@code controller='Order'}, {@code framework='spring'}, {@code
 * method='GET'} and {@code route='/orders/{id}'}, after the app's context path, plus {@code traceparent} and {@code tracestate} when an OpenTelemetry span
 * is current and sampled.
 *
 * <p>The tags are a {@code Map<String, String>} request attribute named {@link
 * #REQUEST_TAGS_ATTRIBUTE}, so they end with the request and never reach the next one a pooled
 * thread serves.
 */
public class SqlCommenterHandlerInterceptor implements HandlerInterceptor {
  /** The request attribute the ORM packages read. */
  public static final String REQUEST_TAGS_ATTRIBUTE = "com.querydoctor.sqlcommenter.request_tags";

  @Override
  public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
    // A static resource or a function endpoint has no controller method to name.
    if (!(handler instanceof HandlerMethod controllerMethod)) return true;

    Map<String, String> tags = new LinkedHashMap<>();
    tags.put("framework", "spring");
    String controller = controllerMethod.getBeanType().getSimpleName().replace("Controller", "");
    if (!controller.isEmpty()) tags.put("controller", controller);
    tags.put("action", controllerMethod.getMethod().getName());
    if (request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE) instanceof String pattern) {
      tags.put("route", mountPath(request) + pattern);
    }
    String method = request.getMethod();
    if (method != null && !method.isEmpty()) tags.put("method", method);
    TraceContext.addTo(tags);
    request.setAttribute(REQUEST_TAGS_ATTRIBUTE, Map.copyOf(tags));
    return true;
  }

  /**
   * What the matched pattern leaves out: the context path, then the servlet path when the
   * DispatcherServlet is mapped under one, such as {@code /mvc/*}. Mapped at {@code /}, the
   * servlet path is the whole request path, which never reaches the route.
   */
  private static String mountPath(HttpServletRequest request) {
    HttpServletMapping mapping = request.getHttpServletMapping();
    boolean underAPath = mapping != null && mapping.getMappingMatch() == MappingMatch.PATH;
    return request.getContextPath() + (underAPath ? request.getServletPath() : "");
  }
}
