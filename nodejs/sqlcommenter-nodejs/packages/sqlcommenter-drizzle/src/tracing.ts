import type { Tag } from "./sqlcommenter.js";
import {
  context,
  createContextKey,
  isSpanContextValid,
  trace,
  type Context,
} from "@opentelemetry/api";

// The key @opentelemetry/core's suppressTracing() sets. createContextKey is
// Symbol.for(description), so this is the same key without importing core.
const SUPPRESS_TRACING_KEY = createContextKey("OpenTelemetry SDK Context Key SUPPRESS_TRACING");

/**
 * Pushes the W3C `traceparent` and `tracestate` of the active span, the values
 * @opentelemetry/core's W3CTraceContextPropagator.inject writes, using the api
 * alone, so the package loads whether or not core is installed.
 */
export function pushW3CTraceContext(tags: Tag[], ctx: Context = context.active()) {
  const spanContext = trace.getSpanContext(ctx);
  if (!spanContext || ctx.getValue(SUPPRESS_TRACING_KEY) === true || !isSpanContextValid(spanContext)) {
    return;
  }
  const flags = (spanContext.traceFlags & 0xff).toString(16).padStart(2, "0");
  tags.push(["traceparent", `00-${spanContext.traceId}-${spanContext.spanId}-${flags}`]);
  if (spanContext.traceState) {
    tags.push(["tracestate", spanContext.traceState.serialize()]);
  }
}
