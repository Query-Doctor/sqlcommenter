import { test } from "node:test";
import assert from "node:assert";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { patchDrizzle } from "../src/index.js";
import { appendComment, alreadyHasTrailingComment } from "../src/sqlcommenter.js";

const tag = "/*db_driver='x'*/";

test("appendComment keeps a trailing semicolon last", () => {
  assert.strictEqual(appendComment("select 1;", tag), `select 1${tag};`);
  assert.strictEqual(appendComment("select 1 ;\n", tag), `select 1${tag};`);
});

test("appendComment leaves a statement without a trailing semicolon as before", () => {
  for (const sql of ["select 1", "select 1\n", "select ';' as a", "select 1; select 2 -- done"]) {
    assert.strictEqual(appendComment(sql, tag), sql + tag);
  }
});

test("a comment before the trailing semicolon counts as already tagged", () => {
  assert.strictEqual(alreadyHasTrailingComment(`select 1${tag};`), true);
  assert.strictEqual(alreadyHasTrailingComment(`select 1${tag};\n`), true);
  assert.strictEqual(alreadyHasTrailingComment("select 1;"), false);
});

test("a raw statement ending in a semicolon is tagged before it", async () => {
  const logged: string[] = [];
  const db = patchDrizzle(drizzle({ logger: { logQuery: (query) => logged.push(query) } }));
  await db.execute(sql`select 1 as one;`);
  assert.match(logged.at(-1)!, /^select 1 as one\/\*db_driver='drizzle',[^;]*\*\/;$/);
});
