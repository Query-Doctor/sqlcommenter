// End to end: the comment reaches Postgres 17 and Query Doctor reads the call site from what
// pg_stat_statements stored. See test/pg.ts for the variables that enable these tests.

import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assertSite, describeOnPostgres } from "./pg.js";
import { findCustomer, OrderService } from "./app/orders.js";

const ORDERS = fileURLToPath(new URL("./app/orders.ts", import.meta.url));

describeOnPostgres("call sites", (env) => {
  test("names the method and the function that sent each query", async () => {
    await new OrderService(env.ds).list();
    await findCustomer(env.ds, 1);

    const listed = await env.storedTags(`SELECT %FROM "sqlc_typeorm_orders"%ORDER BY%`);
    assertSite(listed, ORDERS, "OrderService.list", "find(", "OrderService.list");
    const found = await env.storedTags(`SELECT %FROM "sqlc_typeorm_customers"%WHERE%`);
    assertSite(found, ORDERS, "findCustomer", "findOneBy(", "findCustomer");
  });
});
