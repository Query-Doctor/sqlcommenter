// End to end: call sites that share SQL text or a connection keep their own tags. See test/pg.ts.

import { test } from "node:test";
import assert from "node:assert";
import { fileURLToPath } from "node:url";
import { assertSite, describeOnPostgres, readTags } from "./pg.js";
import { CustomerService, InvoiceService } from "./app/customers.js";
import { OrderService } from "./app/orders.js";

const CUSTOMERS = fileURLToPath(new URL("./app/customers.ts", import.meta.url));
const ORDERS = fileURLToPath(new URL("./app/orders.ts", import.meta.url));

// Statement caching cannot mix call sites: TypeORM's Postgres driver sends every statement
// unnamed, so neither it nor pg keeps a prepared statement between calls (scenario 6 n/a).

describeOnPostgres("call sites sharing SQL or a connection", (env) => {
  test("the same SQL from two call sites sends each call site's own tags", async () => {
    await new CustomerService(env.ds).byId(1);
    await new InvoiceService(env.ds).customer(1);

    const sent = env.sent.filter((text) => text.includes(`FROM "sqlc_typeorm_customers"`));
    assert.strictEqual(sent.length, 2, JSON.stringify(sent));
    assertSite(readTags(sent[0]), CUSTOMERS, "CustomerService.byId", "findOneBy(", "CustomerService.byId");
    assertSite(readTags(sent[1]), CUSTOMERS, "InvoiceService.customer", "findOneBy(", "InvoiceService.customer");

    // pg_stat_statements keeps the first text per statement (SPEC.md section 3), so the second
    // call site's tags reach the driver but not the stored row.
    assertSite(await env.storedTags(`SELECT %FROM "sqlc_typeorm_customers"%WHERE%`), CUSTOMERS, "CustomerService.byId", "findOneBy(", "CustomerService.byId");
  });

  test("call sites taking turns on the one pooled connection keep their own tags", async () => {
    const customers = new CustomerService(env.ds);
    const orders = new OrderService(env.ds);
    for (let i = 0; i < 2; i++) {
      await customers.names();
      await orders.list();
    }

    assert.strictEqual(env.connections(), 1, "every query ran on one connection");
    const sent = env.sent.filter((text) => text.startsWith("SELECT"));
    assert.strictEqual(sent.length, 4, JSON.stringify(sent));
    for (const [index, [file, marker]] of [
      [CUSTOMERS, "CustomerService.names"],
      [ORDERS, "OrderService.list"],
      [CUSTOMERS, "CustomerService.names"],
      [ORDERS, "OrderService.list"],
    ].entries()) {
      assertSite(readTags(sent[index]), file, marker, "find(", marker);
    }
    assertSite(await env.storedTags(`SELECT %"name"%FROM "sqlc_typeorm_customers"%`), CUSTOMERS, "CustomerService.names", "find(", "CustomerService.names");
    assertSite(await env.storedTags(`SELECT %FROM "sqlc_typeorm_orders"%ORDER BY%`), ORDERS, "OrderService.list", "find(", "OrderService.list");
  });
});
