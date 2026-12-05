// End to end: queries sent after a wait, from a task the app started, or by a lazy relation name
// the app's line. See test/pg.ts.

import { test } from "node:test";
import assert from "node:assert";
import { fileURLToPath } from "node:url";
import { assertFile, assertSite, CALLBACK_HOLDER_LIMIT, describeOnPostgres } from "./pg.js";
import { ReportService } from "./app/async.js";

const FILE = fileURLToPath(new URL("./app/async.ts", import.meta.url));

describeOnPostgres("after an await", (env) => {
  test("a query sent after the app waited names its own line", async () => {
    await new ReportService(env.ds).totalAfterWait();

    assertSite(await env.storedTags(`SELECT SUM%`), FILE, "totalAfterWait", "sum(", "ReportService.totalAfterWait");
  });

  test("a query sent from a timer the app started names its own line", async () => {
    await new ReportService(env.ds).countInTimer();

    const tags = await env.storedTags(`SELECT COUNT(%`);
    assertFile(tags, FILE, "countInTimer", "count(");
    // V8 prints the callback as Node's `Timeout._onTimeout`, which names no function of the app.
    assert.strictEqual(tags.func_name, undefined);
  });

  test("a query sent from a timer the app started names the method holding it", { todo: CALLBACK_HOLDER_LIMIT }, async () => {
    await new ReportService(env.ds).countInTimer();

    assert.strictEqual((await env.storedTags(`SELECT COUNT(%`)).func_name, "ReportService.countInTimer");
  });

  test("two queries awaited together each name their own line", async () => {
    await new ReportService(env.ds).loadBoth();

    const orders = await env.storedTags(`SELECT %FROM "sqlc_typeorm_orders"%WHERE%`);
    assertSite(orders, FILE, "loadBoth.orders", "findBy(", "ReportService.loadBoth");
    const customers = await env.storedTags(`SELECT %FROM "sqlc_typeorm_customers"%WHERE%`);
    assertSite(customers, FILE, "loadBoth.customers", "findBy(", "ReportService.loadBoth");
  });

  test("a lazy relation's query names the line that awaited the relation", async () => {
    assert.strictEqual(await new ReportService(env.ds).customerNameOf(1), "Ada");

    const order = await env.storedTags(`SELECT %FROM "sqlc_typeorm_orders"%WHERE%`);
    assertSite(order, FILE, "customerNameOf.order", "findOneByOrFail(", "ReportService.customerNameOf");
    const customer = await env.storedTags(`SELECT %FROM "sqlc_typeorm_customers"%`);
    assertSite(customer, FILE, "customerNameOf.customer", "customer;", "ReportService.customerNameOf");
  });
});
