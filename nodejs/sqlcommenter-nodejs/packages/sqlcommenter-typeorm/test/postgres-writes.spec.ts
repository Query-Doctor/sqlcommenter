// End to end: writes whose query TypeORM sends after its own awaits name the app's line. See
// test/pg.ts.

import { test } from "node:test";
import assert from "node:assert";
import { fileURLToPath } from "node:url";
import { assertSite, describeOnPostgres, readTags, site } from "./pg.js";
import { LedgerService } from "./app/writes.js";
import { queryWithNoAppFrame } from "./app/raw.js";

const FILE = fileURLToPath(new URL("./app/writes.ts", import.meta.url));

describeOnPostgres("writes", (env) => {
  test("repository.insert() names its own line", async () => {
    await new LedgerService(env.ds).record(1, 10);

    const tags = await env.storedTags(`INSERT INTO "sqlc_typeorm_orders"%`);
    assertSite(tags, FILE, "LedgerService.record", "insert(", "LedgerService.record");
  });

  test("repository.upsert() names its own line", async () => {
    await new LedgerService(env.ds).rename(1, "Ada");

    const tags = await env.storedTags(`INSERT INTO "sqlc_typeorm_customers"%ON CONFLICT%`);
    assertSite(tags, FILE, "LedgerService.rename", "upsert(", "LedgerService.rename");
  });

  test("every statement repository.remove() sends names its own line", async () => {
    const service = new LedgerService(env.ds);
    await service.record(1, 14);
    const [{ id }] = await env.ds.query("SELECT id FROM sqlc_typeorm_orders WHERE total = 14");
    env.sent.length = 0;
    await service.cancel(id);

    // remove() loads the entity again, then deletes it in a transaction of its own.
    const sent = env.sent.slice(1);
    assert.deepStrictEqual(
      sent.map((text) => text.split(/[ "/]/)[0]),
      ["SELECT", "START", "DELETE", "COMMIT"],
    );
    const remove = site(FILE, "LedgerService.cancel", "remove(");
    const awaiting = site(FILE, "LedgerService.cancel", "await");
    // The reload is sent after TypeORM's own awaits with no app frame left, so it names the
    // remove() call; the rest resume into the awaiting statement.
    assert.deepStrictEqual(
      sent.map((text) => readTags(text).file),
      [remove, awaiting, awaiting, awaiting],
    );
    for (const text of sent) {
      assert.strictEqual(readTags(text).func_name, "LedgerService.cancel");
    }
  });

  test("two inserts awaited together each name their own line", async () => {
    await new LedgerService(env.ds).recordBoth(1);

    const sent = env.sent.filter((text) => text.startsWith(`INSERT INTO "sqlc_typeorm_orders"`)).map(readTags);
    assert.strictEqual(sent.length, 2);
    const sites = sent.map((tags) => tags.file).sort();
    const first = sent.find((tags) => tags.file === sites[0])!;
    const second = sent.find((tags) => tags.file === sites[1])!;
    assertSite(first, FILE, "recordBoth.first", "insert(", "LedgerService.recordBoth");
    assertSite(second, FILE, "recordBoth.second", "insert(", "LedgerService.recordBoth");
  });

  test("a query with no app frame, sent after an insert, does not inherit the insert's line", async () => {
    await new LedgerService(env.ds).record(1, 13);
    await new Promise((resolve, reject) => queryWithNoAppFrame(env.ds, (error) => (error ? reject(error) : resolve(undefined))));

    const tags = await env.storedTags(`%AS no_app_frame%`);
    assert.strictEqual(tags.file, undefined);
    assert.strictEqual(tags.func_name, undefined);
  });
});
