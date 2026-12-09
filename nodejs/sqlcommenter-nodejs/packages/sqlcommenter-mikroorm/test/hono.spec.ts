import { describe, test } from "node:test";
import assert from "node:assert";
import { Hono as Hono4 } from "hono4";
import { matchedRoutes as matchedRoutes4 } from "hono4/route";
import { Hono as Hono5 } from "hono5";
import { matchedRoutes as matchedRoutes5 } from "hono5/route";
import { withRequestContext } from "../src/http.js";
import { requestTags, sent, setup } from "./sql-log.js";

// End to end: a real Hono app, the README's middleware, a patched MikroORM on in-memory SQLite, and the SQL text the
// driver received. 4.8 is the first Hono with `hono/route`, which the README's example imports.

type HonoClass = typeof Hono5;

const versions: [string, HonoClass, typeof matchedRoutes5][] = [
  ["hono 4.8", Hono4 as unknown as HonoClass, matchedRoutes4 as unknown as typeof matchedRoutes5],
  ["hono 5", Hono5, matchedRoutes5],
];

for (const [name, Hono, matchedRoutes] of versions) {
  describe(name, () => {
    function app() {
      const app = new Hono();
      // The README's example, as written there.
      app.use((c, next) => {
        const context = {
          method: c.req.method,
          // Read when each query runs: the route whose handler is running then. Middleware added
          // with `app.use` matches as method "ALL", and gives no route.
          get route() {
            const running = matchedRoutes(c)[c.req.routeIndex];
            return running && running.method !== "ALL" ? running.path : undefined;
          },
        };
        return withRequestContext(context, next);
      });
      return app;
    }

    test("a handler's query carries the route pattern and method; middleware's, the method", async () => {
      const { logged, query } = await setup();
      const server = app();
      server.use(async (_c, next) => {
        await query("session");
        await next();
      });
      server.get("/items/:id", async (c) => {
        await query("handler");
        return c.json({ ok: true });
      });

      const res = await server.request("/items/42");

      assert.strictEqual(res.status, 200);
      const handlerSql = sent(logged, "handler");
      assert.deepStrictEqual(requestTags(handlerSql), { db_driver: "mikroorm", method: "GET", route: "/items/:id" });
      assert.ok(!handlerSql.includes("42"), `the path reached the SQL: ${handlerSql}`);
      assert.deepStrictEqual(requestTags(sent(logged, "session")), { db_driver: "mikroorm", method: "GET" });
    });

    test("a route in a mounted app carries the mount path and the route pattern", async () => {
      const { logged, query } = await setup();
      const server = app();
      const api = new Hono();
      api.get("/things/:id", async (c) => {
        await query("mounted");
        return c.json({ ok: true });
      });
      server.route("/api", api);

      const res = await server.request("/api/things/7");

      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(requestTags(sent(logged, "mounted")), {
        db_driver: "mikroorm",
        method: "GET",
        route: "/api/things/:id",
      });
    });

    // A catch-all registered after the routes matches every request too, so the last match is not
    // the route that answers.
    test("a catch-all route after the others doesn't take their queries", async () => {
      const { logged, query } = await setup();
      const server = app();
      server.get("/items/:id", async (c) => {
        await query("item");
        return c.json({ ok: true });
      });
      server.get("*", async (c) => {
        await query("fallback");
        return c.text("fallback");
      });

      const statuses = [(await server.request("/items/42")).status, (await server.request("/other")).status];

      assert.deepStrictEqual(statuses, [200, 200]);
      assert.strictEqual(requestTags(sent(logged, "item")).route, "/items/:id");
      assert.strictEqual(requestTags(sent(logged, "fallback")).route, "/*");
    });

    test("a request no route matches sends no route and nothing of its URL", async () => {
      const { logged, query } = await setup();
      const server = app();
      server.use(async (_c, next) => {
        await query("session");
        await next();
      });
      server.get("/items/:id", (c) => c.json({ ok: true }));
      server.notFound(async (c) => {
        await query("not-found");
        return c.text("not found", 404);
      });

      const res = await server.request("/reset-password/abc123?token=s3cret");

      assert.strictEqual(res.status, 404);
      for (const label of ["session", "not-found"]) {
        const sql = sent(logged, label);
        assert.deepStrictEqual(requestTags(sql), { db_driver: "mikroorm", method: "GET" });
        assert.ok(!sql.includes("abc123") && !sql.includes("s3cret"), `the URL reached the SQL: ${sql}`);
      }
    });

    // Hono records these like middleware (`app.all`) or like routes (middleware added for a
    // method), and the example can't tell them apart. Documented in the README; pinned here.
    test("app.all routes carry no route; method middleware carries its pattern", async () => {
      const { logged, query } = await setup();
      const server = app();
      server.all("/any/:id", async (c) => {
        await query("all");
        return c.json({ ok: true });
      });
      server.get("/admin/*", async (_c, next) => {
        await query("admin-middleware");
        await next();
      });
      server.notFound(async (c) => {
        await query("admin-not-found");
        return c.text("not found", 404);
      });

      const statuses = [(await server.request("/any/1")).status, (await server.request("/admin/x")).status];

      assert.deepStrictEqual(statuses, [200, 404]);
      assert.deepStrictEqual(requestTags(sent(logged, "all")), { db_driver: "mikroorm", method: "GET" });
      assert.strictEqual(requestTags(sent(logged, "admin-middleware")).route, "/admin/*");
      assert.strictEqual(requestTags(sent(logged, "admin-not-found")).route, "/admin/*");
    });
  });
}
