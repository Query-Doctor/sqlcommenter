import { test } from "node:test";
import assert from "node:assert";
import { MikroORM } from "@mikro-orm/core";
import { BetterSqliteDriver } from "@mikro-orm/better-sqlite";
import { patchMikroORM } from "../src/index.js";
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
  const orm = patchMikroORM(
    await MikroORM.init({ driver: BetterSqliteDriver, dbName: ":memory:", entities: [], discovery: { warnWhenNoEntities: false }, allowGlobalContext: true }),
  );
  const captured: string[] = [];
  const onQuery = orm.config.get("onQuery");
  orm.config.set("onQuery", (sql: string, params: readonly unknown[]) => {
    const result = onQuery(sql, params);
    captured.push(result);
    return result;
  });
  try {
    assert.deepStrictEqual(await orm.em.execute("select 1 as one;"), [{ one: 1 }]);
    assert.match(captured.at(-1)!, /^select 1 as one\/\*db_driver='mikroorm',[^;]*\*\/;$/);
  } finally {
    await orm.close();
  }
});
