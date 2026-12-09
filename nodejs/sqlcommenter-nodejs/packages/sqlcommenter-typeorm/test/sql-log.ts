import { after } from "node:test";
import assert from "node:assert";
import { DataSource, EntitySchema } from "typeorm";
import { patchTypeORM } from "../src/index.js";

// A patched TypeORM on sql.js, and the SQL text it sent, for tests that drive a real web
// framework and assert on the comment the driver received.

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

const ItemEntity = new EntitySchema({
  name: "Item",
  tableName: "items",
  columns: { id: { type: Number, primary: true, generated: true } },
});

// Every instance a test opens is closed at the end, or its open handles keep the run alive.
const closers: (() => Promise<unknown>)[] = [];
after(() => Promise.all(closers.map((close) => close())));

export async function setup() {
  const dataSource = patchTypeORM(
    new DataSource({ type: "sqljs", entities: [ItemEntity], synchronize: true, logging: false }),
  );
  await dataSource.initialize();
  const logged: string[] = [];
  const db = (dataSource.driver as any).databaseConnection;
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    logged.push(sql);
    return prepare(sql);
  };
  const query = (label: string) =>
    dataSource.query(`SELECT '${label}' = '${label}' AS ok`).then(() => undefined);
  closers.push(() => dataSource.destroy());
  return { logged, query };
}

// Each query carries a distinct literal, so the test can find the SQL a given step sent.
export const sent = (logged: string[], label: string) => {
  const found = logged.find((q) => q.includes(`'${label}' = '${label}'`));
  assert.ok(found, `expected the "${label}" query to run`);
  return found;
};
