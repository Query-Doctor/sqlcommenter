// End to end: where the comment goes in raw SQL, and what a query with no app frame sends.
// See test/pg.ts.

import { test } from "node:test";
import assert from "node:assert";
import { fileURLToPath } from "node:url";
import { assertSite, describeOnPostgres, readTags } from "./pg.js";
import { countOver, countTagged, queryWithNoAppFrame, TAGGED } from "./app/raw.js";

const FILE = fileURLToPath(new URL("./app/raw.ts", import.meta.url));

describeOnPostgres("raw SQL", (env) => {
  test("a statement ending in ';' gets the comment before the ';'", async () => {
    await countOver(env.ds, 1);

    assert.strictEqual(env.sent.length, 1);
    assert.match(env.sent[0], /WHERE total > \$1\/\*[^;]*\*\/;$/);
    // pg_stat_statements stores the statement without its ';'.
    const [text] = await env.stored(`%count(*) AS n FROM sqlc_typeorm_orders%`);
    assert.match(text, /WHERE total > \$1\/\*[^;]*\*\/$/);
    assertSite(readTags(text), FILE, "countOver", "query(", "countOver");
  });

  test("a statement already ending in a comment is sent unchanged", async () => {
    await countTagged(env.ds);

    assert.deepStrictEqual(env.sent, [TAGGED]);
    assert.deepStrictEqual(await env.stored(`%AS tagged%`), [TAGGED]);
  });

  test("a query sent with no app frame on the stack sends no file or func_name", async () => {
    await new Promise((resolve, reject) => queryWithNoAppFrame(env.ds, (error) => (error ? reject(error) : resolve(undefined))));

    const tags = await env.storedTags(`%AS no_app_frame%`);
    assert.strictEqual(tags.db_driver, "typeorm");
    assert.strictEqual(tags.file, undefined);
    assert.strictEqual(tags.func_name, undefined);
  });
});
