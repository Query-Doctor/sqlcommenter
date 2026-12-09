import { test } from "node:test";
import assert from "node:assert";
import { ROOT_CONTEXT, trace } from "@opentelemetry/api";
import { TraceState } from "@opentelemetry/core";
import { withRequestContext } from "../src/http.js";
import { serializeTags, type Tag } from "../src/sqlcommenter.js";
import { pushW3CTraceContext } from "../src/tracing.js";
import { requestTags, sent, setup } from "./sql-log.js";

// An empty value names nothing: `route=''` would group every query under a route called ''.

test("empty context values are left out of the comment; 0 and false are kept", async () => {
  const { logged, query } = await setup();
  await new Promise((resolve, reject) =>
    withRequestContext(
      { route: "", method: "GET", tenant: "", user: null, absent: undefined, page: 0, admin: false },
      () => query("empty-values").then(resolve, reject),
    ),
  );

  assert.deepStrictEqual(requestTags(sent(logged, "empty-values")), {
    admin: "false",
    db_driver: "mikroorm",
    method: "GET",
    page: "0",
  });
});

test("an empty trace state is left out of the comment", () => {
  const span = {
    traceId: "5bd66ef5095369c7b0d1f8f4bd33716a",
    spanId: "c532cb4098ac3dd2",
    traceFlags: 1,
    traceState: new TraceState(""),
  };
  const tags: Tag[] = [];
  pushW3CTraceContext(tags, trace.setSpanContext(ROOT_CONTEXT, span));

  assert.strictEqual(serializeTags(tags), "/*traceparent='00-5bd66ef5095369c7b0d1f8f4bd33716a-c532cb4098ac3dd2-01'*/");
});

test("tags that are all empty append no comment", () => {
  assert.strictEqual(serializeTags([["route", ""]]), "");
});
