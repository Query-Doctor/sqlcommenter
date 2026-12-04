package com.querydoctor.sqlcommenter.spring;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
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
 * method='GET'} and {@code route='/orders/{id}'}, plus {@code traceparent} and {@code tracestate} when an OpenTelemetry span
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
    tags.put("controller", controllerMethod.getBeanType().getSimpleName().replace("Controller", ""));
    tags.put("action", controllerMethod.getMethod().getName());
    if (request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE) instanceof String route) {
      tags.put("route", route);
    }
    String method = request.getMethod();
    if (method != null && !method.isEmpty()) tags.put("method", method);
    TraceContext.addTo(tags);
    request.setAttribute(REQUEST_TAGS_ATTRIBUTE, Map.copyOf(tags));
    return true;
  }
}
