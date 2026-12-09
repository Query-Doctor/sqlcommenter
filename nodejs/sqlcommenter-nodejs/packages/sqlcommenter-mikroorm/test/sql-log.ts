import { after } from "node:test";
import assert from "node:assert";
import { MikroORM, EntitySchema } from "@mikro-orm/core";
import { BetterSqliteDriver } from "@mikro-orm/better-sqlite";
import { patchMikroORM } from "../src/index.js";

// A patched MikroORM on in-memory SQLite, and the SQL text it sent, for tests that drive a real
// web framework and assert on the comment the driver received.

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

const ItemSchema = new EntitySchema({
  name: "Item",
  tableName: "items",
  properties: { id: { type: "number", primary: true } },
});

// Every instance a test opens is closed at the end, or its open handles keep the run alive.
const closers: (() => Promise<unknown>)[] = [];
after(() => Promise.all(closers.map((close) => close())));

export async function setup() {
  const orm = patchMikroORM(
    await MikroORM.init({
      driver: BetterSqliteDriver,
      dbName: ":memory:",
      entities: [ItemSchema],
      allowGlobalContext: true,
    }),
  );
  const logged: string[] = [];
  const onQuery = orm.config.get("onQuery");
  orm.config.set("onQuery", (sql: string, params: readonly unknown[]) => {
    const result = onQuery(sql, params);
    logged.push(result);
    return result;
  });
  const query = (label: string) =>
    orm.em.fork().execute(`SELECT '${label}' = '${label}' AS ok`).then(() => undefined);
  closers.push(() => orm.close());
  return { logged, query };
}

// Each query carries a distinct literal, so the test can find the SQL a given step sent.
export const sent = (logged: string[], label: string) => {
  const found = logged.find((q) => q.includes(`'${label}' = '${label}'`));
  assert.ok(found, `expected the "${label}" query to run`);
  return found;
};
