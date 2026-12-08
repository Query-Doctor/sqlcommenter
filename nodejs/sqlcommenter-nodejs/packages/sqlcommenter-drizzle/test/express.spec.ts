import { after, describe, test } from "node:test";
import assert from "node:assert";
import type { AddressInfo } from "node:net";
import express4 from "express4";
import express5 from "express5";
import { sql } from "drizzle-orm";
import { pgTable, serial, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { patchDrizzle } from "../src/index.js";
import { sqlcommenterExpress } from "../src/express.js";

// End to end: a real Express app (4 and 5), a patched drizzle on pglite, and the SQL text the
// driver received. Express only sets `req.route` while a route's handlers run, so the middleware
// can't read the route when it runs; these tests pin that queries still carry the matched
// pattern, and that queries issued before a route matches carry no route at all.

const items = pgTable("items", { id: serial("id").primaryKey(), name: text("name") });

function tag(sql: string, key: string): string | undefined {
  const match = sql.match(new RegExp(`${key}='([^']*)'`));
  return match ? decodeURIComponent(match[1]) : undefined;
}

// One pglite for the whole file, closed at the end. A pglite per test, never closed, left a
// WebAssembly instance per test for the GC to free, and Node 24.22 crashed doing it
// (V8 "Check failed: jit_page_->allocations_.erase(addr) == 1").
const logged: string[] = [];
const db = patchDrizzle(
  drizzle({ schema: { items }, logger: { logQuery: (query) => logged.push(query) } }),
);
const ready = db.$client.exec("CREATE TABLE items(id serial primary key, name text);");
after(() => db.$client.close());

// Tests in a file run one at a time, so each one starts from an empty log.
async function setup() {
  await ready;
  logged.length = 0;
  const query = (label: string) =>
    db.select().from(items).where(sqlLabel(label)).then(() => undefined);
  return { logged, query };
}

// Each query carries a distinct literal, so the test can find the SQL a given step sent.
const sqlLabel = (label: string) => sql`${sql.raw(`'${label}'`)} = ${sql.raw(`'${label}'`)}`;
const sent = (logged: string[], label: string) => {
  const found = logged.find((q) => q.includes(`'${label}' = '${label}'`));
  assert.ok(found, `expected the "${label}" query to run`);
  return found;
};

type ExpressFactory = typeof express5;

async function serve(app: ReturnType<ExpressFactory>, paths: string[]) {
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await Promise.all(paths.map((p) => fetch(`http://127.0.0.1:${port}${p}`).then((r) => r.status)));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const versions: [string, ExpressFactory][] = [
  ["express 4", express4 as unknown as ExpressFactory],
  ["express 5", express5],
];

for (const [name, express] of versions) {
  describe(name, () => {
    test("a handler's query carries the route pattern and method, not the path", async () => {
      const { logged, query } = await setup();
      const app = express();
      app.use(sqlcommenterExpress());
      app.get("/items/:id", async (_req, res) => {
        await query("handler");
        res.json({ ok: true });
      });

      assert.deepStrictEqual(await serve(app, ["/items/42"]), [200]);
      const handlerSql = sent(logged, "handler");
      assert.strictEqual(tag(handlerSql, "route"), "/items/:id");
      assert.strictEqual(tag(handlerSql, "method"), "GET");
      assert.ok(!handlerSql.includes("42"), "the raw path must not reach the comment");
    });

    test("a route in a mounted router carries the mount path and the route pattern", async () => {
      const { logged, query } = await setup();
      const app = express();
      app.use(sqlcommenterExpress());
      const router = express.Router();
      router.get("/items/:id", async (_req, res) => {
        await query("routed");
        res.json({ ok: true });
      });
      app.use("/api", router);

      assert.deepStrictEqual(await serve(app, ["/api/items/7"]), [200]);
      assert.strictEqual(tag(sent(logged, "routed"), "route"), "/api/items/:id");
    });

    // Express exposes the path a router's mount matched, not its pattern, so a parameter in the
    // mount path reaches the tag as its value. Documented in the README; pinned here.
    test("a router mounted on a parameterised path contributes the matched path", async () => {
      const { logged, query } = await setup();
      const app = express();
      app.use(sqlcommenterExpress());
      const router = express.Router();
      router.get("/items/:id", async (_req, res) => {
        await query("mounted-param");
        res.json({ ok: true });
      });
      app.use("/users/:userId", router);

      assert.deepStrictEqual(await serve(app, ["/users/5/items/7"]), [200]);
      assert.strictEqual(tag(sent(logged, "mounted-param"), "route"), "/users/5/items/:id");
    });

    test("a query before any route matches carries the method and no route", async () => {
      const { logged, query } = await setup();
      const app = express();
      app.use(sqlcommenterExpress());
      // An auth-style lookup in global middleware: Express hasn't picked a route yet.
      app.use(async (_req, _res, next) => {
        await query("middleware");
        next();
      });
      app.get("/items/:id", async (_req, res) => {
        await query("handler");
        res.json({ ok: true });
      });

      assert.deepStrictEqual(await serve(app, ["/items/1"]), [200]);
      const middlewareSql = sent(logged, "middleware");
      assert.strictEqual(tag(middlewareSql, "method"), "GET");
      assert.ok(!middlewareSql.includes("route="), `no route tag expected, got: ${middlewareSql}`);
      assert.strictEqual(tag(sent(logged, "handler"), "route"), "/items/:id");
    });

    test("a request no route matches carries no route", async () => {
      const { logged, query } = await setup();
      const app = express();
      app.use(sqlcommenterExpress());
      app.get("/items/:id", (_req, res) => {
        res.json({ ok: true });
      });
      app.use(async (_req, res) => {
        await query("not-found");
        res.status(404).end();
      });

      assert.deepStrictEqual(await serve(app, ["/nowhere/123"]), [404]);
      const notFoundSql = sent(logged, "not-found");
      assert.ok(!notFoundSql.includes("route="), `no route tag expected, got: ${notFoundSql}`);
      assert.ok(!notFoundSql.includes("undefined"), "an unset field must not be sent as 'undefined'");
    });

    test("concurrent requests keep their own route", async () => {
      const { logged, query } = await setup();
      const app = express();
      app.use(sqlcommenterExpress());
      const slow = () => new Promise((resolve) => setTimeout(resolve, 20));
      app.get("/a/:id", async (_req, res) => {
        await slow();
        await query("route-a");
        res.json({});
      });
      app.get("/b/:id", async (_req, res) => {
        await query("route-b");
        await slow();
        res.json({});
      });

      assert.deepStrictEqual(await serve(app, ["/a/1", "/b/2"]), [200, 200]);
      assert.strictEqual(tag(sent(logged, "route-a"), "route"), "/a/:id");
      assert.strictEqual(tag(sent(logged, "route-b"), "route"), "/b/:id");
    });

    test("options.context adds fields, leaves out unset ones, and can set the route", async () => {
      const { logged, query } = await setup();
      const app = express();
      app.use(
        sqlcommenterExpress({
          context: (req) => ({
            controller: "items",
            tenant: undefined,
            ...(req.url.startsWith("/fixed") ? { route: "fixed" } : {}),
          }),
        }),
      );
      app.get("/items/:id", async (_req, res) => {
        await query("with-context");
        res.json({});
      });
      app.get("/fixed/:id", async (_req, res) => {
        await query("fixed-route");
        res.json({});
      });

      assert.deepStrictEqual(await serve(app, ["/items/1", "/fixed/1"]), [200, 200]);
      const withContext = sent(logged, "with-context");
      assert.strictEqual(tag(withContext, "controller"), "items");
      assert.strictEqual(tag(withContext, "route"), "/items/:id");
      assert.ok(!withContext.includes("tenant="), `an undefined field must be left out: ${withContext}`);
      assert.strictEqual(tag(sent(logged, "fixed-route"), "route"), "fixed");
    });
  });
}
