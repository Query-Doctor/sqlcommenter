package com.querydoctor.sqlcommenter.spring;

import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.SpanContext;
import java.util.Map;
import java.util.StringJoiner;

/**
 * The W3C trace context of the OpenTelemetry span current when the request reached its controller.
 * OpenTelemetry is optional: without it there is none.
 */
final class TraceContext {
  private TraceContext() {}

  private static final boolean OPENTELEMETRY = present("io.opentelemetry.api.trace.Span");

  static void addTo(Map<String, String> tags) {
    if (OPENTELEMETRY) FromOpenTelemetry.addTo(tags);
  }

  private static boolean present(String className) {
    try {
      Class.forName(className, false, TraceContext.class.getClassLoader());
      return true;
    } catch (ClassNotFoundException | LinkageError e) {
      return false;
    }
  }

  // Every OpenTelemetry type stays in here, so an app without it never links one.
  private static final class FromOpenTelemetry {
    static void addTo(Map<String, String> tags) {
      SpanContext span = Span.current().getSpanContext();
      if (!span.isValid() || !span.isSampled()) return;
      tags.put(
          "traceparent",
          "00-" + span.getTraceId() + "-" + span.getSpanId() + "-" + span.getTraceFlags().asHex());
      StringJoiner state = new StringJoiner(",");
      span.getTraceState().forEach((key, value) -> state.add(key + "=" + value));
      if (state.length() > 0) tags.put("tracestate", state.toString());
    }
  }
}
