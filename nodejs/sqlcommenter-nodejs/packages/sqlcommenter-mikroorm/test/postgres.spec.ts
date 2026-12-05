// End to end: the comment reaches Postgres 17 and Query Doctor reads the call site from
// what pg_stat_statements stored. Set SQLCOMMENTER_PG to `user:password@host:port/db` of a
// Postgres with pg_stat_statements loaded; without it these tests are skipped.

import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { MikroORM } from "@mikro-orm/postgresql";
import { patchMikroORM } from "../src/index.js";
import { withRequestContext } from "../src/http.js";
import * as pg from "./pg.js";
import { CustomerSchema, OrderSchema } from "./app/schema.js";
// Imported by name, as an app does: V8 names a function called as `app.listOrders()`
// `Module.listOrders`.
import {
  OrderService,
  addOrder,
  backendPid,
  countOrdersRaw,
  customerOfOrder,
  findForInvoice,
  findForShipping,
  maxTotalCommented,
  orderCounts,
  placeOrder,
  refund,
  restock,
  startReport,
  sumTotals,
  totalAfterWait,
} from "./app/orders.js";
import { buildServer } from "./app/server.js";

const ORDERS = fileURLToPath(new URL("./app/orders.ts", import.meta.url));
const SERVER = fileURLToPath(new URL("./app/server.ts", import.meta.url));

describe("MikroORM on Postgres", { skip: !pg.url && "SQLCOMMENTER_PG is not set" }, () => {
  let orm: MikroORM;
  let stats: Awaited<ReturnType<typeof pg.connect>>;
  // What the driver sent, read from knex's `query` event. That event fires after
  // onQuery returns, so the listener is never on the stack the caller is read from.
  const sent: string[] = [];
  let stackTraceLimit: number;

  /** The tags Query Doctor reads from the one stored statement matching `pattern`. */
  async function storedTags(pattern: string): Promise<pg.Tags> {
    const texts = await pg.stored(stats, pattern);
    assert.strictEqual(texts.length, 1, `statements matching ${pattern}: ${texts.join("\n")}`);
    return pg.readTags(texts[0]);
  }

  /** The tags of every sent statement that includes `fragment`. */
  function sentTags(fragment: string): pg.Tags[] {
    return sent.filter((sql) => sql.includes(fragment)).map(pg.readTags);
  }

  function assertSite(tags: pg.Tags, file: string, marker: string, call: string, funcName: string | undefined) {
    assert.deepStrictEqual(pg.callSite(tags.file), pg.site(file, marker, call), `file of ${marker}`);
    assert.strictEqual(tags.func_name, funcName, `func_name of ${marker}`);
  }

  before(async () => {
    // node --test keeps Node's default of 10 frames; pin it so a deeper limit set
    // elsewhere can't hide a caller that falls out of view in an app.
    stackTraceLimit = Error.stackTraceLimit;
    Error.stackTraceLimit = 10;
    stats = await pg.connect();
    // One pooled connection, so every test reuses it across call sites.
    orm = await MikroORM.init({
      clientUrl: pg.url,
      entities: [CustomerSchema, OrderSchema],
      pool: { min: 1, max: 1 },
    });
    await orm.schema.refreshDatabase();
    patchMikroORM(orm);
    orm.em.getKnex().on("query", (data: { sql: string }) => sent.push(data.sql));
  });

  beforeEach(async () => {
    await stats.query("TRUNCATE sqlc_mikro_orders, sqlc_mikro_customers RESTART IDENTITY");
    await stats.query("INSERT INTO sqlc_mikro_customers (name) VALUES ('ada'), ('alan')");
    await stats.query("INSERT INTO sqlc_mikro_orders (total, customer_id) VALUES (150, 1), (20, 2)");
    await pg.reset(stats);
    sent.length = 0;
  });

  after(async () => {
    Error.stackTraceLimit = stackTraceLimit;
    await orm?.close();
    await stats?.end();
  });

  test("a service method names its own line", async () => {
    await new OrderService(orm.em.fork()).largeOrders();
    const tags = await storedTags('%from "sqlc_mikro_orders" as "o0" where "o0"."total" >=%');
    assert.strictEqual(tags.db_driver, "mikroorm");
    assertSite(tags, ORDERS, "largeOrders", "await", "OrderService.largeOrders");
  });

  // --- 1. Transactions ----------------------------------------------------------

  test("1a: a query inside the transactional callback names its line", async () => {
    await placeOrder(orm.em.fork(), 1, 300);
    const tags = await storedTags('%from "sqlc_mikro_customers" as "c0" where "c0"."id" = $1 and "c0"."name" !=%');
    assert.deepStrictEqual(pg.callSite(tags.file), pg.site(ORDERS, "placeOrder.find", "await"));
  });

  test("1a: the insert flushed when the callback returns names the transactional line", async () => {
    await placeOrder(orm.em.fork(), 1, 300);
    // MikroORM buffers `tx.create` and writes it when the callback returns, so the
    // line that sent the insert is the one that opened the transaction.
    const tags = await storedTags('insert into "sqlc_mikro_orders"%');
    assertSite(tags, ORDERS, "placeOrder.transactional", "await", "placeOrder");
  });

  test(
    "1a: a query inside the transactional callback is named after the function holding the callback",
    { todo: "a stack frame shows the arrow's caller, not the function that lexically holds it, so the arrow has no name to send" },
    async () => {
      await placeOrder(orm.em.fork(), 1, 300);
      const tags = await storedTags('%from "sqlc_mikro_customers" as "c0" where "c0"."id" = $1 and "c0"."name" !=%');
      assert.strictEqual(tags.func_name, "placeOrder");
    },
  );

  test("1b: a query between begin and commit names its line", async () => {
    await restock(orm.em.fork(), 2);
    const tags = await storedTags('%from "sqlc_mikro_customers" as "c0" where "c0"."id" = $1 and "c0"."name" like%');
    assertSite(tags, ORDERS, "restock.find", "await", "restock");
  });

  test("1b: the insert flushed at commit names the commit line", async () => {
    await restock(orm.em.fork(), 2);
    // `em.create` only queues the entity; `commit()` flushes it, so the insert names
    // the commit line, not the create line.
    const tags = await storedTags('insert into "sqlc_mikro_orders"%');
    assertSite(tags, ORDERS, "restock.commit", "await", "restock");
  });

  test("1b: the insert written by em.flush() names the flush line", async () => {
    await addOrder(orm.em.fork(), 1);
    const tags = await storedTags('insert into "sqlc_mikro_orders"%');
    assertSite(tags, ORDERS, "addOrder", "await", "addOrder");
  });

  // --- 2. Savepoints ------------------------------------------------------------

  test("2: a query inside a nested transaction names its line", async () => {
    await refund(orm.em.fork(), 1);
    assert.ok(sent.some((sql) => /^savepoint /i.test(sql)), `a savepoint was sent: ${sent.join("\n")}`);
    const tags = await storedTags('%count(*)%from "sqlc_mikro_orders" as "o0" where "o0"."total" <%');
    assert.deepStrictEqual(pg.callSite(tags.file), pg.site(ORDERS, "refund.count", "await"));
  });

  test("2: the insert flushed when the savepoint is released names the nested transactional line", async () => {
    await refund(orm.em.fork(), 1);
    const tags = await storedTags('insert into "sqlc_mikro_orders"%');
    // The line is inside the outer callback, an arrow, so it has no func_name (see the
    // 1a todo above).
    assert.deepStrictEqual(pg.callSite(tags.file), pg.site(ORDERS, "refund.savepoint", "await"));
  });

  // --- 3. After an await, and in a task the app started -------------------------

  test("3: a query after a timer names its line", async () => {
    await totalAfterWait(orm.em.fork());
    const tags = await storedTags('%count(*)%from "sqlc_mikro_orders" as "o0" where "o0"."total" <=%');
    assertSite(tags, ORDERS, "totalAfterWait", "await", "totalAfterWait");
  });

  test("3: a query in a task started on a later tick names the task's line", async () => {
    await startReport(orm.em.fork());
    const tags = await storedTags('%from "sqlc_mikro_customers" as "c0" where "c0"."name" ilike%');
    assertSite(tags, ORDERS, "buildReport", "await", "buildReport");
  });

  test(
    "3: a method returning the query's promise without awaiting it names its own line",
    { todo: "V8 keeps no async frame for a function that returns a promise it did not await, so the frame that awaited it is named" },
    async () => {
      await new OrderService(orm.em.fork()).recentOrders();
      const tags = await storedTags('%from "sqlc_mikro_orders" as "o0" where "o0"."id" >%');
      assertSite(tags, ORDERS, "recentOrders", "find(", "OrderService.recentOrders");
    },
  );

  // --- 4. Lazy relations --------------------------------------------------------

  test("4: loading a reference names the line that touched it", async () => {
    await customerOfOrder(orm.em.fork(), 1);
    const tags = await storedTags('%from "sqlc_mikro_customers" as "c0" where "c0"."id" = $1 limit $2%');
    assertSite(tags, ORDERS, "customerOfOrder", "await", "customerOfOrder");
  });

  test("4: the N+1, a collection loaded in a loop, names the loop's line", async () => {
    await orderCounts(orm.em.fork());
    const tags = await storedTags('%from "sqlc_mikro_orders" as "o0" where "o0"."customer_id" in ($1)%');
    assertSite(tags, ORDERS, "orderCounts", "await", "orderCounts");
  });

  // --- 5. One statement text from two call sites --------------------------------

  test("5: two call sites sending the same SQL each send their own line", async () => {
    await findForInvoice(orm.em.fork(), 1);
    await findForShipping(orm.em.fork(), 1);
    const [invoice, shipping] = sentTags('from "sqlc_mikro_customers" as "c0" where "c0"."id" = 1 limit 1');
    assertSite(invoice, ORDERS, "findForInvoice", "await", "findForInvoice");
    assertSite(shipping, ORDERS, "findForShipping", "await", "findForShipping");
    // pg_stat_statements keeps the first text it records for a statement (SPEC.md
    // section 3), so the second call site's tags never reach it.
    const stored = await storedTags('%from "sqlc_mikro_customers" as "c0" where "c0"."id" = $1 limit $2%');
    assert.deepStrictEqual(stored, invoice);
  });

  // --- 6. Statement and caller caching ------------------------------------------

  test("6: the caller cache keeps call sites and routes apart", async () => {
    const run = (route: string, find: typeof findForInvoice) =>
      new Promise<void>((resolve, reject) => {
        withRequestContext({ route, method: "GET" }, () => find(orm.em.fork(), 2).then(() => resolve(), reject));
      });
    for (let i = 0; i < 2; i++) {
      await run("/invoices/:id", findForInvoice);
      await run("/shipments/:id", findForShipping);
    }
    const tags = sentTags('from "sqlc_mikro_customers" as "c0" where "c0"."id" = 2 limit 1');
    assert.strictEqual(tags.length, 4);
    for (const [index, each] of tags.entries()) {
      const invoice = index % 2 === 0;
      assertSite(each, ORDERS, invoice ? "findForInvoice" : "findForShipping", "await", invoice ? "findForInvoice" : "findForShipping");
      assert.strictEqual(each.route, invoice ? "/invoices/:id" : "/shipments/:id");
    }
  });

  test("6: MikroORM sends values inline, so Postgres holds no prepared statement to mix call sites", async () => {
    await findForInvoice(orm.em.fork(), 1);
    const rows = await orm.em.getConnection().execute("select count(*)::int as n from pg_prepared_statements");
    assert.deepStrictEqual(rows, [{ n: 0 }]);
  });

  // --- 7. A pooled connection reused across call sites --------------------------

  test("7: one pooled connection keeps each call site's tags", async () => {
    const first = await backendPid(orm.em.fork());
    await new OrderService(orm.em.fork()).largeOrders();
    await totalAfterWait(orm.em.fork());
    assert.strictEqual(await backendPid(orm.em.fork()), first, "the pool reused its one connection");
    assertSite(
      await storedTags('%from "sqlc_mikro_orders" as "o0" where "o0"."total" >=%'),
      ORDERS, "largeOrders", "await", "OrderService.largeOrders",
    );
    assertSite(
      await storedTags('%count(*)%from "sqlc_mikro_orders" as "o0" where "o0"."total" <=%'),
      ORDERS, "totalAfterWait", "await", "totalAfterWait",
    );
  });

  // --- 8. Request keys ----------------------------------------------------------

  test("8a: two routes through one call site each send their own route", async () => {
    const server = await buildServer(orm);
    try {
      assert.strictEqual((await server.inject({ url: "/customers/1/orders" })).statusCode, 200);
      assert.strictEqual((await server.inject({ url: "/reports/customers/1" })).statusCode, 200);
    } finally {
      await server.close();
    }
    const [orders, reports] = sentTags('from "sqlc_mikro_orders" as "o0" where "o0"."customer_id" = 1');
    for (const tags of [orders, reports]) {
      assertSite(tags, SERVER, "ordersOf", "await", "ordersOf");
      assert.strictEqual(tags.method, "GET");
    }
    assert.strictEqual(orders.route, "/customers/:id/orders");
    assert.strictEqual(reports.route, "/reports/customers/:id");
  });

  test("8b: a query outside a request sends no request keys", async () => {
    await new OrderService(orm.em.fork()).largeOrders();
    const tags = await storedTags('%from "sqlc_mikro_orders" as "o0" where "o0"."total" >=%');
    assert.strictEqual(tags.route, undefined);
    assert.strictEqual(tags.method, undefined);
  });

  test("8c: two concurrent requests on different routes keep their own route", async () => {
    // Both requests wait here until both are in flight, then query.
    let arrived = 0;
    let release!: () => void;
    const bothArrived = new Promise<void>((resolve) => (release = resolve));
    const server = await buildServer(orm, async () => {
      if (++arrived === 2) release();
      await bothArrived;
    });
    try {
      const responses = await Promise.all([
        server.inject({ url: "/customers/1/orders" }),
        server.inject({ url: "/reports/customers/2" }),
      ]);
      assert.deepStrictEqual(responses.map((r) => r.statusCode), [200, 200]);
    } finally {
      await server.close();
    }
    const [customer1] = sentTags('where "o0"."customer_id" = 1');
    const [customer2] = sentTags('where "o0"."customer_id" = 2');
    assert.strictEqual(customer1.route, "/customers/:id/orders");
    assert.strictEqual(customer2.route, "/reports/customers/:id");
  });

  // --- Raw SQL -----------------------------------------------------------------

  test("em.execute() names its line", async () => {
    await sumTotals(orm.em.fork());
    assertSite(await storedTags("select sum(total) as s from sqlc_mikro_orders%"), ORDERS, "sumTotals", "execute(", "sumTotals");
  });

  // --- 9. Placement -------------------------------------------------------------

  test("9a: a statement ending in ';' gets the comment before the ';'", async () => {
    await countOrdersRaw(orm.em.fork());
    assert.strictEqual(sent.length, 1);
    assert.match(sent[0], /^select count\(\*\) as n from sqlc_mikro_orders\/\*[^;]*\*\/;$/);
    // Postgres stores a statement without its trailing ';', so the tags reach it only
    // because the comment is before the ';'.
    assertSite(await storedTags("select count(*) as n from sqlc_mikro_orders%"), ORDERS, "countOrdersRaw", "await", "countOrdersRaw");
  });

  test("9b: a statement already ending in a comment is sent unchanged", async () => {
    await maxTotalCommented(orm.em.fork());
    assert.deepStrictEqual(sent, ["select max(total) as m from sqlc_mikro_orders /* reporting */"]);
    assert.deepStrictEqual(await pg.stored(stats, "select max(total)%"), [
      "select max(total) as m from sqlc_mikro_orders /* reporting */",
    ]);
  });

  // --- 10. A query with no app frame --------------------------------------------

  test("10: a query a library sends on its own gets no file", async () => {
    // A health check living in node_modules that queries on a timer, so no app frame
    // is on its stack.
    const healthCheck = vm.runInThisContext(
      "(em) => new Promise((resolve, reject) => setImmediate(() => em.execute('select 1 as healthy').then(resolve, reject)))",
      { filename: "/srv/app/node_modules/health-check/index.js" },
    ) as (em: unknown) => Promise<unknown>;
    await healthCheck(orm.em.fork());
    const tags = await storedTags("select $1 as healthy%");
    assert.strictEqual(tags.db_driver, "mikroorm");
    assert.strictEqual(tags.file, undefined);
    assert.strictEqual(tags.func_name, undefined);
  });
});
