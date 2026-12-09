import { describe, test } from "node:test";
import assert from "node:assert";
import fastify40 from "fastify4-0";
import fastify4 from "fastify4";
import fastify5 from "fastify";
import { sqlcommenterFastify } from "../src/fastify.js";
import { requestTags, sent, setup } from "./sql-log.js";

// End to end: a real Fastify app, a patched MikroORM on in-memory SQLite, and the SQL text the driver received.

type FastifyFactory = typeof fastify5;

// 4.0.0 is the oldest version the package supports; it predates `request.routeOptions` (4.10).
const versions: [string, FastifyFactory][] = [
  ["fastify 4.0.0", fastify40 as unknown as FastifyFactory],
  ["fastify 4", fastify4 as unknown as FastifyFactory],
  ["fastify 5", fastify5],
];

for (const [name, Fastify] of versions) {
  describe(name, () => {
    // The plugin must apply globally, covering routes registered in the parent scope that a plain
    // encapsulated `register` would miss, and cover the whole request lifecycle, so a query in an
    // auth plugin's own `onRequest` (registered after it) is tagged too, not only the handler's.
    test("hook and handler queries carry the route pattern and method", async () => {
      const { logged, query } = await setup();
      const app = Fastify();
      await app.register(sqlcommenterFastify);
      app.addHook("onRequest", async () => {
        await query("session");
      });
      app.get("/items/:id", async () => {
        await query("handler");
        return { ok: true };
      });

      const res = await app.inject({ method: "GET", url: "/items/42" });
      await app.close();

      assert.strictEqual(res.statusCode, 200);
      for (const label of ["session", "handler"]) {
        assert.deepStrictEqual(requestTags(sent(logged, label)), {
          db_driver: "mikroorm",
          method: "GET",
          route: "/items/:id",
        });
      }
    });

    test("a route in a prefixed plugin carries the prefix and the route pattern", async () => {
      const { logged, query } = await setup();
      const app = Fastify();
      await app.register(sqlcommenterFastify);
      await app.register(
        async (api) => {
          api.get("/things/:id", async () => {
            await query("prefixed");
            return { ok: true };
          });
        },
        { prefix: "/api" },
      );

      const res = await app.inject({ method: "GET", url: "/api/things/7" });
      await app.close();

      assert.strictEqual(res.statusCode, 200);
      assert.deepStrictEqual(requestTags(sent(logged, "prefixed")), {
        db_driver: "mikroorm",
        method: "GET",
        route: "/api/things/:id",
      });
    });

    test("options.context adds fields", async () => {
      const { logged, query } = await setup();
      const app = Fastify();
      await app.register(sqlcommenterFastify, {
        context: (request) => ({ controller: "items", host: request.headers.host }),
      });
      app.get("/items/:id", async () => {
        await query("with-context");
        return { ok: true };
      });

      await app.inject({ method: "GET", url: "/items/42", headers: { host: "x" } });
      await app.close();

      assert.deepStrictEqual(requestTags(sent(logged, "with-context")), {
        controller: "items",
        db_driver: "mikroorm",
        host: "x",
        method: "GET",
        route: "/items/:id",
      });
    });

    // A hook queries on every request, including one no route matches. Its URL is not a route
    // pattern, makes a route per URL, and carries the query string, so none of it may be sent.
    test("a request no route matches sends no route and nothing of its URL", async () => {
      const { logged, query } = await setup();
      const app = Fastify();
      await app.register(sqlcommenterFastify);
      app.addHook("onRequest", async () => {
        await query("session");
      });
      app.get("/items/:id", async () => ({ ok: true }));
      app.setNotFoundHandler(async (_request, reply) => {
        await query("not-found");
        return reply.code(404).send();
      });

      const res = await app.inject({ method: "GET", url: "/reset-password/abc123?token=s3cret" });
      await app.close();

      assert.strictEqual(res.statusCode, 404);
      for (const label of ["session", "not-found"]) {
        const sql = sent(logged, label);
        assert.deepStrictEqual(requestTags(sql), { db_driver: "mikroorm", method: "GET" });
        assert.ok(!sql.includes("abc123") && !sql.includes("s3cret"), `the URL reached the SQL: ${sql}`);
      }
    });
  });
}
