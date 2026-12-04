import { test, before, after } from "node:test";
import assert from "node:assert";
import { context, trace, ROOT_CONTEXT, type Context, type ContextManager } from "@opentelemetry/api";
import { pgTable, integer } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { patchDrizzle } from "../src/index.js";
import { withRequestContext } from "../src/http.js";

// A synchronous context manager: enough here, because drizzle reaches
// prepareQuery synchronously from prepare() and from the first then().
let current: Context = ROOT_CONTEXT;
const manager: ContextManager = {
  active: () => current,
  with(ctx, fn, thisArg, ...args) {
    const previous = current;
    current = ctx;
    try {
      return fn.call(thisArg, ...args);
    } finally {
      current = previous;
    }
  },
  bind: (_ctx, target) => target,
  enable() {
    return this;
  },
  disable() {
    return this;
  },
};
before(() => context.setGlobalContextManager(manager));
after(() => context.disable());

function inTrace<T>(traceId: string, fn: () => T): T {
  const span = { traceId, spanId: "c532cb4098ac3dd2", traceFlags: 1 };
  return context.with(trace.setSpanContext(ROOT_CONTEXT, span), fn);
}

const things = pgTable("things", { id: integer("id") });

async function setup() {
  const logged: string[] = [];
  const db = patchDrizzle(drizzle({ logger: { logQuery: (query) => logged.push(query) } }));
  await db.$client.exec("create table things (id int)");
  return { db, logged };
}

test("a query run inside a trace carries traceparent and the request's tags", async () => {
  const { db, logged } = await setup();
  // then() reaches prepareQuery synchronously, so it has to start inside both scopes.
  let run: Promise<unknown> | undefined;
  withRequestContext({ route: "/a", method: "GET" }, () => {
    run = inTrace("5bd66ef5095369c7b0d1f8f4bd33716a", () => db.select().from(things).then((rows) => rows));
  });
  await run;
  assert.match(logged.at(-1)!, /traceparent='00-5bd66ef5095369c7b0d1f8f4bd33716a-c532cb4098ac3dd2-01'/);
  assert.match(logged.at(-1)!, /route='%2Fa'/);
});

// A named statement is sent once per connection under its name; the same name
// with different text is an error on Postgres ("Prepared statements must be
// unique"), and later runs would carry the first trace's tags anyway.
test("a statement prepared in two traces and two requests gets the same text", async () => {
  const { db, logged } = await setup();
  function prepareThings() {
    return db.select().from(things).prepare("things_all");
  }
  let first: ReturnType<typeof prepareThings> | undefined;
  let second: ReturnType<typeof prepareThings> | undefined;
  withRequestContext({ route: "/a", method: "GET" }, () => {
    first = inTrace("5bd66ef5095369c7b0d1f8f4bd33716a", prepareThings);
  });
  withRequestContext({ route: "/b", method: "POST" }, () => {
    second = inTrace("0af7651916cd43dd8448eb211c80319c", prepareThings);
  });
  await first!.execute();
  await second!.execute();
  const runs = logged.filter((q) => q.includes('from "things"'));
  assert.strictEqual(runs.length, 2);
  assert.strictEqual(runs[1], runs[0]);
  assert.doesNotMatch(runs[0], /traceparent|route=|method=/);
  assert.match(runs[0], /^select .*\/\*db_driver='drizzle',file='[^']+',func_name='prepareThings'\*\/$/);
});
