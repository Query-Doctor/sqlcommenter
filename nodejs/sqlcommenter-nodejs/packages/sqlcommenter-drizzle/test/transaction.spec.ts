import { test } from "node:test";
import assert from "node:assert";
import { pgTable, serial, text } from "drizzle-orm/pg-core";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { patchDrizzle } from "../src/index.js";

// The call sites of queries in a transaction are asserted on Postgres in postgres.spec.ts.
// These pin that wrapping the transaction callback leaves drizzle's commit and rollback alone.

const t = pgTable("t", {
  id: serial("id").primaryKey(),
  name: text("name"),
});

async function setupDb() {
  const db = patchDrizzle(drizzle({ schema: { t } }));
  await db.$client.exec("CREATE TABLE t (id serial primary key, name text);");
  return db;
}

test("wrapping the transaction preserves commit semantics", async () => {
  const db = await setupDb();
  await db.transaction(async (tx) => {
    await tx.insert(t).values({ name: "committed" });
  });
  const rows = await db.select().from(t).where(eq(t.name, "committed"));
  assert.strictEqual(rows.length, 1);
});

test("wrapping the transaction preserves rollback semantics", async () => {
  const db = await setupDb();
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.insert(t).values({ name: "rolledback" });
      throw new Error("boom");
    }),
    /boom/,
  );
  const rows = await db.select().from(t).where(eq(t.name, "rolledback"));
  assert.strictEqual(rows.length, 0, "the errored transaction must roll back");
});
