// End to end: queries inside TypeORM's transactions name the app's line. See test/pg.ts.

import { test } from "node:test";
import assert from "node:assert";
import { fileURLToPath } from "node:url";
import { assertSite, CALLBACK_HOLDER_LIMIT, describeOnPostgres } from "./pg.js";
import { CheckoutService } from "./app/transactions.js";

const FILE = fileURLToPath(new URL("./app/transactions.ts", import.meta.url));

describeOnPostgres("transactions", (env) => {
  test("a query in the transaction callback names its own line", async () => {
    await new CheckoutService(env.ds).placeInTransaction(1, 7);

    // No func_name: see CALLBACK_HOLDER_LIMIT and the test after this one.
    assertSite(await env.storedTags(`INSERT INTO "sqlc_typeorm_orders"%`), FILE, "placeInTransaction", "insert(", undefined);
  });

  test("a query in the transaction callback names the method holding it", { todo: CALLBACK_HOLDER_LIMIT }, async () => {
    await new CheckoutService(env.ds).placeInTransaction(1, 7);

    const tags = await env.storedTags(`INSERT INTO "sqlc_typeorm_orders"%`);
    assert.strictEqual(tags.func_name, "CheckoutService.placeInTransaction");
  });

  // TypeORM sends a write when save() is awaited, not at commit, so the write names the save line.
  test("a write between startTransaction and commitTransaction names its own line", async () => {
    await new CheckoutService(env.ds).placeWithQueryRunner(1, 8);

    const tags = await env.storedTags(`INSERT INTO "sqlc_typeorm_orders"%`);
    assertSite(tags, FILE, "placeWithQueryRunner", "await", "CheckoutService.placeWithQueryRunner");
    assert.ok(env.sent.some((text) => text.startsWith("COMMIT")), "the transaction was committed");
  });

  test("a query in a nested transaction, under a savepoint, names its own line", async () => {
    await new CheckoutService(env.ds).repriceNested(1, 9);

    assert.ok(env.sent.some((text) => text.startsWith("SAVEPOINT typeorm_1")), "the inner transaction is a savepoint");
    // No func_name: see CALLBACK_HOLDER_LIMIT and the test after this one.
    assertSite(await env.storedTags(`UPDATE "sqlc_typeorm_orders"%`), FILE, "repriceNested", "await", undefined);
  });

  test("a query in a nested transaction names the method holding it", { todo: CALLBACK_HOLDER_LIMIT }, async () => {
    await new CheckoutService(env.ds).repriceNested(1, 9);

    const tags = await env.storedTags(`UPDATE "sqlc_typeorm_orders"%`);
    assert.strictEqual(tags.func_name, "CheckoutService.repriceNested");
  });
});
