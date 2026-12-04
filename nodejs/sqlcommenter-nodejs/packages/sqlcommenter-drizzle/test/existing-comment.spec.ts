import { test } from "node:test";
import assert from "node:assert";
import { sql } from "drizzle-orm";
import { pgTable, integer } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { patchDrizzle } from "../src/index.js";
import { alreadyHasTrailingComment } from "../src/sqlcommenter.js";

function loggedDb() {
  const logged: string[] = [];
  const db = patchDrizzle(drizzle({ logger: { logQuery: (query) => logged.push(query) } }));
  return { db, logged };
}

// A comment inside the statement, such as a pg_hint_plan hint or a `*/` in a
// string literal, is not our tags: only a comment at the end is.
test("tags a statement that starts with an optimizer hint", async () => {
  const { db, logged } = loggedDb();
  await db.execute(sql`/*+ SeqScan(pg_class) */ select count(*) from pg_class`);
  assert.match(logged.at(-1)!, /^\/\*\+ SeqScan\(pg_class\) \*\/ select count\(\*\) from pg_class\/\*db_driver='drizzle',.*\*\/$/);
});

test("tags a statement with a comment in the middle", async () => {
  const { db, logged } = loggedDb();
  await db.execute(sql`select /* note */ 1`);
  assert.match(logged.at(-1)!, /^select \/\* note \*\/ 1\/\*db_driver='drizzle',.*\*\/$/);
});

test("tags a statement with */ inside a string literal", async () => {
  const { db, logged } = loggedDb();
  await db.execute(sql`select '*/' as x`);
  assert.match(logged.at(-1)!, /^select '\*\/' as x\/\*db_driver='drizzle',.*\*\/$/);
});

test("leaves a statement that already ends in a comment alone", async () => {
  const { db, logged } = loggedDb();
  await db.execute(sql`select 1 /* app tags */`);
  assert.strictEqual(logged.at(-1), "select 1 /* app tags */");
});

const things = pgTable("things", { id: integer("id") });

// prepareQuery writes the comment into the query object, which a prepared
// statement reuses, so the second run must see the tags and add none.
test("a prepared statement executed twice carries one comment", async () => {
  const { db, logged } = loggedDb();
  await db.execute(sql`create table things (id int)`);
  const prepared = db.select().from(things).prepare("things_all");
  await prepared.execute();
  await prepared.execute();
  const runs = logged.filter((q) => q.includes('from "things"'));
  assert.strictEqual(runs.length, 2);
  for (const q of runs) {
    assert.strictEqual(q.match(/\/\*db_driver=/g)?.length, 1, q);
  }
});

test("alreadyHasTrailingComment only looks at the end", () => {
  assert.strictEqual(alreadyHasTrailingComment("select 1/*a='b'*/"), true);
  assert.strictEqual(alreadyHasTrailingComment("select 1/*a='b'*/  \n"), true);
  assert.strictEqual(alreadyHasTrailingComment("/*+ hint */ select 1"), false);
  assert.strictEqual(alreadyHasTrailingComment("select '*/'"), false);
});
