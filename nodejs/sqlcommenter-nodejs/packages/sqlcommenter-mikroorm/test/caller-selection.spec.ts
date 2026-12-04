import { test } from "node:test";
import assert from "node:assert";
import { callerFromStack } from "../src/index.js";

// Stacks as `new Error().stack` prints them inside traceCaller, captured from an
// app on MikroORM 6.6 and Postgres. A query that waited on the connection pool
// resumes from Node's microtask queue, so a Node frame sits below MikroORM's.
const header = [
  "Error",
  "    at traceCaller (/app/node_modules/@query-doctor/sqlcommenter-mikroorm/dist/cjs/index.js:64:17)",
  "    at <anonymous> (/app/node_modules/@query-doctor/sqlcommenter-mikroorm/dist/cjs/index.js:99:22)",
  "    at PostgreSqlConnection.execute (/app/node_modules/@mikro-orm/knex/AbstractSqlConnection.js:137:49)",
];

test("skips Node's own frames and selects the app's frame", () => {
  const stack = [
    ...header,
    "    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)",
    "    at async QueryBuilder.execute (/app/node_modules/@mikro-orm/knex/query/QueryBuilder.js:723:21)",
    "    at async PostgreSqlDriver.find (/app/node_modules/@mikro-orm/knex/AbstractSqlDriver.js:75:24)",
    "    at async SqlEntityManager.find (/app/node_modules/@mikro-orm/core/EntityManager.js:147:25)",
    "    at async DashboardService.load (/app/src/dashboard.service.ts:22:21)",
  ].join("\n");
  const caller = callerFromStack(stack);
  assert.ok(caller?.file.endsWith("/src/dashboard.service.ts:22:21"), caller?.file);
  assert.strictEqual(caller?.symbol, "DashboardService.load");
});

test("skips a frame with no file location, such as Promise.all", () => {
  const stack = [
    ...header,
    "    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)",
    "    at async QueryBuilder.execute (/app/node_modules/@mikro-orm/knex/query/QueryBuilder.js:723:21)",
    "    at async SqlEntityManager.count (/app/node_modules/@mikro-orm/core/EntityManager.js:1283:23)",
    "    at async Promise.all (index 0)",
    "    at async DashboardService.load (/app/src/dashboard.service.ts:20:43)",
  ].join("\n");
  const caller = callerFromStack(stack);
  assert.ok(caller?.file.endsWith("/src/dashboard.service.ts:20:43"), caller?.file);
  assert.strictEqual(caller?.symbol, "DashboardService.load");
});

test("returns no caller, not a Node frame, when the app's frame is out of view", () => {
  const stack = [
    ...header,
    "    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)",
    "    at async QueryBuilder.execute (/app/node_modules/@mikro-orm/knex/query/QueryBuilder.js:723:21)",
  ].join("\n");
  assert.strictEqual(callerFromStack(stack), undefined);
});
