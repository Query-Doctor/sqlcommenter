import { after } from "node:test";
import assert from "node:assert";
import { sql } from "drizzle-orm";
import { pgTable, serial, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { patchDrizzle } from "../src/index.js";

// A patched drizzle on pglite, and the SQL text it sent, for tests that drive a real web
// framework and assert on the comment the driver received.

const items = pgTable("items", { id: serial("id").primaryKey(), name: text("name") });

export function tag(sql: string, key: string): string | undefined {
  const match = sql.match(new RegExp(`${key}='([^']*)'`));
  return match ? decodeURIComponent(match[1]) : undefined;
}

/**
 * The comment's tags other than the call site (`file`, `func_name`), which depend on the test's
 * own stack: what the request put in the comment, and the driver name.
 */
export function requestTags(sql: string): Record<string, string> {
  // A value keeps `*` unencoded (a route such as `/*`), but its `/` is encoded, so the last `/*`
  // opens the comment.
  const comment = sql.slice(sql.lastIndexOf("/*")).match(/^\/\*(.*)\*\/;?\s*$/);
  assert.ok(comment, `expected a trailing comment: ${sql}`);
  const tags: Record<string, string> = {};
  for (const pair of comment[1].split(",")) {
    const [key, value] = pair.split("=");
    if (key === "file" || key === "func_name") continue;
    tags[decodeURIComponent(key)] = decodeURIComponent(value.slice(1, -1));
  }
  return tags;
}

// One pglite per test file, closed at the end. A pglite per test, never closed, left a
// WebAssembly instance per test for the GC to free, and Node 24.22 crashed doing it
// (V8 "Check failed: jit_page_->allocations_.erase(addr) == 1").
const logged: string[] = [];
const db = patchDrizzle(
  drizzle({ schema: { items }, logger: { logQuery: (query) => logged.push(query) } }),
);
const ready = db.$client.exec("CREATE TABLE items(id serial primary key, name text);");
after(() => db.$client.close());

// Tests in a file run one at a time, so each one starts from an empty log.
export async function setup() {
  await ready;
  logged.length = 0;
  const query = (label: string) =>
    db.select().from(items).where(sqlLabel(label)).then(() => undefined);
  return { logged, query };
}

// Each query carries a distinct literal, so the test can find the SQL a given step sent.
const sqlLabel = (label: string) => sql`${sql.raw(`'${label}'`)} = ${sql.raw(`'${label}'`)}`;
export const sent = (logged: string[], label: string) => {
  const found = logged.find((q) => q.includes(`'${label}' = '${label}'`));
  assert.ok(found, `expected the "${label}" query to run`);
  return found;
};
