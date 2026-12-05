// End to end: queries sent during a request carry its route and method, and only its. See test/pg.ts.

import { test } from "node:test";
import assert from "node:assert";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import { sqlcommenterFastify } from "../src/fastify.js";
import { assertSite, describeOnPostgres, readTags } from "./pg.js";
import { CustomerService } from "./app/customers.js";
import { OrderService } from "./app/orders.js";

const CUSTOMERS = fileURLToPath(new URL("./app/customers.ts", import.meta.url));
const ORDERS = fileURLToPath(new URL("./app/orders.ts", import.meta.url));

describeOnPostgres("request keys", (env) => {
  test("one call site reached from two routes sends each route", async () => {
    const app = Fastify();
    await app.register(sqlcommenterFastify);
    const orders = new OrderService(env.ds);
    app.get("/orders", async () => await orders.list());
    app.get("/customers/:id/orders", async () => await orders.list());
    try {
      assert.strictEqual((await app.inject({ method: "GET", url: "/orders" })).statusCode, 200);
      assert.strictEqual((await app.inject({ method: "GET", url: "/customers/1/orders" })).statusCode, 200);
    } finally {
      await app.close();
    }

    const sent = env.sent.filter((text) => text.includes(`FROM "sqlc_typeorm_orders"`)).map(readTags);
    assert.deepStrictEqual(
      sent.map(({ route, method }) => ({ route, method })),
      [
        { route: "/orders", method: "GET" },
        { route: "/customers/:id/orders", method: "GET" },
      ],
    );
    for (const tags of sent) {
      assertSite(tags, ORDERS, "OrderService.list", "find(", "OrderService.list");
    }
  });

  test("a query outside a request sends no route or method", async () => {
    await new OrderService(env.ds).list();

    const tags = await env.storedTags(`SELECT %FROM "sqlc_typeorm_orders"%ORDER BY%`);
    assertSite(tags, ORDERS, "OrderService.list", "find(", "OrderService.list");
    assert.strictEqual(tags.route, undefined);
    assert.strictEqual(tags.method, undefined);
  });

  test("two requests in flight on different routes keep their own route", async () => {
    // Both handlers wait until both requests have arrived, then query, so their queries interleave.
    let arrived = 0;
    let release!: () => void;
    const bothArrived = new Promise<void>((resolve) => (release = resolve));
    const meet = async () => {
      if (++arrived === 2) {
        release();
      }
      await bothArrived;
    };
    const app = Fastify();
    await app.register(sqlcommenterFastify);
    const orders = new OrderService(env.ds);
    const customers = new CustomerService(env.ds);
    app.get("/orders", async () => {
      await meet();
      return await orders.list();
    });
    app.post("/customers/:id", async () => {
      await meet();
      return await customers.byId(1);
    });
    try {
      const responses = await Promise.all([
        app.inject({ method: "GET", url: "/orders" }),
        app.inject({ method: "POST", url: "/customers/1" }),
      ]);
      assert.deepStrictEqual(responses.map((response) => response.statusCode), [200, 200]);
    } finally {
      await app.close();
    }

    const listed = env.sent.filter((text) => text.includes(`FROM "sqlc_typeorm_orders"`)).map(readTags);
    const found = env.sent.filter((text) => text.includes(`FROM "sqlc_typeorm_customers"`)).map(readTags);
    assert.strictEqual(listed.length, 1);
    assert.strictEqual(found.length, 1);
    assertSite(listed[0], ORDERS, "OrderService.list", "find(", "OrderService.list");
    assert.deepStrictEqual([listed[0].route, listed[0].method], ["/orders", "GET"]);
    assertSite(found[0], CUSTOMERS, "CustomerService.byId", "findOneBy(", "CustomerService.byId");
    assert.deepStrictEqual([found[0].route, found[0].method], ["/customers/:id", "POST"]);
  });
});
