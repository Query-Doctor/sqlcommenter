import { test } from "node:test";
import assert from "node:assert";
import { ROOT_CONTEXT, trace, type Context, type SpanContext } from "@opentelemetry/api";
import { W3CTraceContextPropagator, TraceState, suppressTracing } from "@opentelemetry/core";
import { pushW3CTraceContext } from "../src/tracing.js";
import type { Tag } from "../src/sqlcommenter.js";

// @opentelemetry/core is a dev dependency only, as the reference these tests
// compare against: the package itself formats trace context with the api alone.
function fromCore(ctx: Context): Tag[] {
  const tags: Tag[] = [];
  new W3CTraceContextPropagator().inject(ctx, tags, {
    set(carrier, key, value) {
      carrier.push([key, value]);
    },
  });
  return tags;
}

function ours(ctx: Context): Tag[] {
  const tags: Tag[] = [];
  pushW3CTraceContext(tags, ctx);
  return tags;
}

const valid: SpanContext = {
  traceId: "5bd66ef5095369c7b0d1f8f4bd33716a",
  spanId: "c532cb4098ac3dd2",
  traceFlags: 1,
};

function withSpan(span: SpanContext): Context {
  return trace.setSpanContext(ROOT_CONTEXT, span);
}

test("matches core with no span", () => {
  assert.deepStrictEqual(ours(ROOT_CONTEXT), []);
  assert.deepStrictEqual(fromCore(ROOT_CONTEXT), []);
});

test("matches core for every trace flag value core formats correctly", () => {
  for (let traceFlags = 0; traceFlags < 16; traceFlags++) {
    const ctx = withSpan({ ...valid, traceFlags });
    assert.deepStrictEqual(ours(ctx), fromCore(ctx));
  }
});

test("matches core with a trace state", () => {
  const ctx = withSpan({ ...valid, traceState: new TraceState("congo=t61rcWkgMzE,rojo=00f067aa0ba902b7") });
  assert.deepStrictEqual(ours(ctx), fromCore(ctx));
  assert.deepStrictEqual(ours(ctx)[1], ["tracestate", "congo=t61rcWkgMzE,rojo=00f067aa0ba902b7"]);
});

test("matches core for an invalid span context", () => {
  for (const span of [
    { ...valid, traceId: "00000000000000000000000000000000" },
    { ...valid, spanId: "0000000000000000" },
    { ...valid, traceId: "not-hex" },
  ]) {
    assert.deepStrictEqual(ours(withSpan(span)), []);
    assert.deepStrictEqual(fromCore(withSpan(span)), []);
  }
});

test("matches core when tracing is suppressed", () => {
  const ctx = suppressTracing(withSpan(valid));
  assert.deepStrictEqual(fromCore(ctx), []);
  assert.deepStrictEqual(ours(ctx), []);
});

// Core writes `0` + hex, which is three digits from 16 up. W3C trace-flags is
// always two hex digits.
test("writes two hex digits for every trace flag value", () => {
  for (let traceFlags = 0; traceFlags < 256; traceFlags++) {
    const [[, traceparent]] = ours(withSpan({ ...valid, traceFlags }));
    assert.strictEqual(traceparent, `00-${valid.traceId}-${valid.spanId}-${traceFlags.toString(16).padStart(2, "0")}`);
  }
});
