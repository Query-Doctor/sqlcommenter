import { test } from "node:test";
import assert from "node:assert";
import { callerFromStack } from "../src/index.js";

// Stacks as `new Error().stack` prints them inside traceCaller, in the shape of
// one captured from MikroORM on Postgres (see the mikroorm package's copy of this
// test). A query that resumes from Node's microtask queue has a Node frame below
// the ORM's.
const header = [
  "Error",
  "    at traceCaller (/app/node_modules/@query-doctor/sqlcommenter-typeorm/dist/cjs/index.js:64:17)",
  "    at <anonymous> (/app/node_modules/@query-doctor/sqlcommenter-typeorm/dist/cjs/index.js:99:22)",
  "    at PostgresQueryRunner.query (/app/node_modules/typeorm/driver/postgres/PostgresQueryRunner.js:174:36)",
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

// TypeORM 1.x under source maps: its maps name `src/` files beside `node_modules`, so every
// TypeORM frame reads as the app's. The files V8 ran are still under `node_modules`.
const typeorm1 = {
  formatted: [
    "Error",
    "    at traceCaller (/app/node_modules/@query-doctor/sqlcommenter-typeorm/dist/cjs/index.js:64:17)",
    "    at Object.apply (/app/node_modules/@query-doctor/sqlcommenter-typeorm/dist/cjs/index.js:99:22)",
    "    at SelectQueryBuilder.loadRawResults (/app/src/query-builder/SelectQueryBuilder.ts:3916:43)",
    "    at async SelectQueryBuilder.executeEntitiesAndRawResults (/app/src/query-builder/SelectQueryBuilder.ts:3638:37)",
    "    at async OrderService.list (/app/src/orders.service.ts:14:12)",
  ].join("\n"),
  raw: [
    { file: "/app/node_modules/@query-doctor/sqlcommenter-typeorm/dist/cjs/index.js", functionName: "apply" },
    { file: "/app/node_modules/typeorm/query-builder/SelectQueryBuilder.js", functionName: "loadRawResults" },
    { file: "/app/node_modules/typeorm/query-builder/SelectQueryBuilder.js", functionName: "executeEntitiesAndRawResults" },
    { file: "/app/dist/orders.service.js", functionName: "list" },
  ],
};

test("skips a library frame whose source map names a file outside node_modules", () => {
  const caller = callerFromStack(typeorm1.formatted, typeorm1.raw);
  assert.ok(caller?.file.endsWith("/src/orders.service.ts:14:12"), caller?.file);
  assert.strictEqual(caller?.symbol, "OrderService.list");
});

// A bundle with source maps: the app and its libraries run from one file, and only the mapped
// paths tell them apart.
test("skips a bundled library frame by its mapped path", () => {
  const stack = [
    "Error",
    "    at traceCaller (/app/node_modules/@query-doctor/sqlcommenter-typeorm/src/index.ts:64:17)",
    "    at Object.apply (/app/node_modules/@query-doctor/sqlcommenter-typeorm/src/index.ts:99:22)",
    "    at SelectQueryBuilder.loadRawResults (/app/node_modules/typeorm/query-builder/SelectQueryBuilder.js:3916:43)",
    "    at async OrderService.list (/app/src/orders.service.ts:14:12)",
  ].join("\n");
  const raw = [
    { file: "/app/dist/main.js", functionName: "apply" },
    { file: "/app/dist/main.js", functionName: "loadRawResults" },
    { file: "/app/dist/main.js", functionName: "list" },
  ];
  const caller = callerFromStack(stack, raw);
  assert.ok(caller?.file.endsWith("/src/orders.service.ts:14:12"), caller?.file);
});

test("ignores the files V8 ran when their count doesn't match the formatted frames", () => {
  // One file too few: pairing them by position would check each frame against its neighbour's
  // file, so only the formatted frames are judged.
  const caller = callerFromStack(typeorm1.formatted, typeorm1.raw.slice(1));
  assert.ok(caller?.file.endsWith("/src/query-builder/SelectQueryBuilder.ts:3916:43"), caller?.file);
});

test("sends no symbol for an unnamed function V8 prints after the object that called it", () => {
  const stack = [
    "Error",
    "    at traceCaller (/app/node_modules/@query-doctor/sqlcommenter-typeorm/dist/cjs/index.js:64:17)",
    "    at Object.apply (/app/node_modules/@query-doctor/sqlcommenter-typeorm/dist/cjs/index.js:99:22)",
    "    at Repository.count (/app/node_modules/typeorm/repository/Repository.js:120:29)",
    "    at Timeout._onTimeout (/app/src/reports.ts:17:39)",
    "    at listOnTimeout (node:internal/timers:605:17)",
  ].join("\n");
  const raw = [
    { file: "/app/node_modules/@query-doctor/sqlcommenter-typeorm/dist/cjs/index.js", functionName: "apply" },
    { file: "/app/node_modules/typeorm/repository/Repository.js", functionName: "count" },
    { file: "/app/src/reports.ts" },
    { file: "node:internal/timers", functionName: "listOnTimeout" },
  ];
  const caller = callerFromStack(stack, raw);
  assert.ok(caller?.file.endsWith("/src/reports.ts:17:39"), caller?.file);
  assert.strictEqual(caller?.symbol, undefined);
});
