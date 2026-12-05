// Reads what Postgres received and stored, the way Query Doctor reads it.
//
// Set SQLCOMMENTER_PG to `user:password@host:port/db` of a Postgres with pg_stat_statements
// loaded. Without it the Postgres tests are skipped, unless SQLCOMMENTER_REQUIRE_PG=1 (set in
// CI), which makes a missing or unreachable database fail the run.

import { describe, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import pg from "pg";
import type { DataSource } from "typeorm";
import { patchTypeORM } from "../src/index.js";
import { entities } from "./app/entities.js";

const PG = process.env.SQLCOMMENTER_PG;
export const url = PG ? `postgres://${PG}` : undefined;
export const required = process.env.SQLCOMMENTER_REQUIRE_PG === "1";

if (required && !url) {
  throw new Error("SQLCOMMENTER_REQUIRE_PG=1 but SQLCOMMENTER_PG is not set");
}

const skip = url ? false : "set SQLCOMMENTER_PG to run against Postgres";

const require = createRequire(import.meta.url);

/**
 * The TypeORM versions under test. 0.3 is the package's own dev dependency. 1.x's source maps
 * place its sources in `src/` beside the `node_modules` it is installed in. Installed in this
 * package's own `node_modules`, they would land in this package's `src/` and be skipped as this
 * integration's code, hiding that case; installed in `test/typeorm-1`, they land in
 * `test/typeorm-1/src/`, which reads as app code just as an app's own `src/` does.
 */
const typeormVersions: { label: string; typeorm?: typeof import("typeorm"); missing?: string }[] = [
  { label: "TypeORM 0.3", typeorm: require("typeorm") },
  { label: "TypeORM 1.x", ...installedIn("./typeorm-1/") },
];

/**
 * Loads TypeORM from `directory`'s own `node_modules`. Resolution would otherwise walk up to this
 * package's `node_modules` and test 0.3 twice under the other label.
 */
function installedIn(directory: string) {
  const own = fileURLToPath(new URL(`${directory}node_modules/`, import.meta.url));
  const from = createRequire(new URL(`${directory}package.json`, import.meta.url));
  let path: string | undefined;
  try {
    path = from.resolve("typeorm");
  } catch {
    // Not installed anywhere: reported below like a copy outside `directory`.
  }
  if (path?.startsWith(own)) {
    return { typeorm: from(path) };
  }
  const missing = `run npm ci in test/${directory.slice(2, -1)} to test this version`;
  if (required) {
    throw new Error(missing);
  }
  return { missing };
}

/**
 * Query Doctor's reading of a trailing comment (SPEC.md section 3): the last comment at the end,
 * split on `,` then `=`, quotes stripped, `\'` unescaped, percent-decoded.
 */
export function readTags(text: string): Record<string, string> {
  let end = text.trimEnd();
  if (end.endsWith(";")) {
    end = end.slice(0, -1).trimEnd();
  }
  if (!end.endsWith("*/")) {
    return {};
  }
  const body = end.slice(end.lastIndexOf("/*") + 2, -2);
  const tags: Record<string, string> = {};
  for (const pair of body.split(",")) {
    const [key, value] = pair.split("=");
    if (!key || !value) {
      continue;
    }
    const unquoted = value.replace(/^'/, "").replace(/'$/, "");
    tags[decodeURIComponent(key.replace(/\\'/g, "'"))] = decodeURIComponent(unquoted.replace(/\\'/g, "'"));
  }
  return tags;
}

/** The 1-based line of `file` holding `marker`, such as `// site: listOrders`. */
export function lineOf(file: string, marker: string): number {
  const lines = readFileSync(file, "utf8").split("\n");
  const index = lines.findIndex((line) => line.includes(marker));
  if (index < 0) {
    throw new Error(`${marker} not found in ${file}`);
  }
  return index + 1;
}

/**
 * The `file` tag of the call site on the `// site: <marker>` line of `file`, its column at `at`,
 * which must occur once on the line. V8 puts the column on the name of the function the line
 * called (`find(` in `return await repo.find()`), or on the `await` of a statement that is waiting
 * for one (`await` in `await repo.save()`).
 */
export function site(file: string, marker: string, at: string): string {
  const line = lineOf(file, `// site: ${marker}`);
  const text = readFileSync(file, "utf8").split("\n")[line - 1];
  const index = text.indexOf(at);
  if (index < 0 || text.indexOf(at, index + 1) >= 0) {
    throw new Error(`${at} is not on line ${line} of ${file} exactly once`);
  }
  return `${file}:${line}:${index + 1}`;
}

export async function connect(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
  return client;
}

export async function reset(client: pg.Client): Promise<void> {
  await client.query("SELECT pg_stat_statements_reset()");
}

/** The stored texts of the statements matching `pattern`, an ILIKE pattern. */
export async function stored(client: pg.Client, pattern: string): Promise<string[]> {
  const { rows } = await client.query(
    "SELECT query FROM pg_stat_statements WHERE query ILIKE $1 AND query NOT LIKE '%pg_stat_statements%'",
    [pattern],
  );
  return rows.map((row) => row.query);
}

/**
 * A copy of the `pg` module whose clients record every statement text they send, for the cases
 * pg_stat_statements cannot show: it keeps only the first text per statement (SPEC.md section 3),
 * so two call sites or two routes sending the same SQL share one stored entry. TypeORM takes the
 * module through its `driver` option.
 */
function recordingDriver(): { driver: typeof pg; sent: string[]; connections: () => number } {
  const sent: string[] = [];
  let connections = 0;
  class RecordingClient extends pg.Client {
    constructor(config?: string | pg.ClientConfig) {
      super(config);
      connections++;
    }

    // @ts-expect-error pg's overloads don't survive a pass-through override
    query(config: any, ...rest: any[]) {
      const text = typeof config === "string" ? config : config?.text;
      if (typeof text === "string") {
        sent.push(text);
      }
      // @ts-expect-error see above
      return super.query(config, ...rest);
    }
  }
  // pg's Pool is bound to pg's own Client, so the pool is told which client to build.
  class RecordingPool extends pg.Pool {
    constructor(options?: pg.PoolConfig) {
      super({ ...options, Client: RecordingClient } as pg.PoolConfig);
    }
  }
  return { driver: { ...pg, Client: RecordingClient, Pool: RecordingPool } as typeof pg, sent, connections: () => connections };
}

export type PostgresEnv = {
  /** A patched DataSource with one pooled connection, which every call site reuses. */
  ds: DataSource;
  /** Every statement text the driver sent since the test began. */
  sent: string[];
  /** How many connections the DataSource has opened since it was created. */
  connections(): number;
  /** The tags Query Doctor reads from the one stored statement matching `pattern`. */
  storedTags(pattern: string): Promise<Record<string, string>>;
  /** Every stored text matching `pattern`. */
  stored(pattern: string): Promise<string[]>;
};

/**
 * Runs `body` once per TypeORM version against a fresh schema, at Node's default stack depth of
 * 10 frames, with pg_stat_statements and the driver recording reset before each test.
 */
export function describeOnPostgres(title: string, body: (env: PostgresEnv) => void) {
  for (const { label, typeorm, missing } of typeormVersions) {
    describe(`${title} (${label})`, { skip: skip || missing || false }, () => {
      let stats: pg.Client;
      let stackTraceLimit: number;
      const recording = recordingDriver();
      const env: PostgresEnv = {
        ds: undefined as unknown as DataSource,
        sent: recording.sent,
        connections: recording.connections,
        async storedTags(pattern) {
          const texts = await stored(stats, pattern);
          assert.strictEqual(texts.length, 1, `one statement matching ${pattern}, got ${JSON.stringify(texts)}`);
          return readTags(texts[0]);
        },
        stored: (pattern) => stored(stats, pattern),
      };

      before(async () => {
        stackTraceLimit = Error.stackTraceLimit;
        Error.stackTraceLimit = 10;
        try {
          stats = await connect();
        } catch (error) {
          throw new Error(`cannot reach Postgres at SQLCOMMENTER_PG: ${error}`);
        }
        env.ds = patchTypeORM(
          new typeorm!.DataSource({
            type: "postgres",
            url,
            driver: recording.driver,
            entities: entities(typeorm!),
            poolSize: 1,
          }),
        );
        await env.ds.initialize();
        await env.ds.query("DROP TABLE IF EXISTS sqlc_typeorm_orders, sqlc_typeorm_customers");
        await env.ds.synchronize();
        await env.ds.query("INSERT INTO sqlc_typeorm_customers (name) VALUES ('Ada')");
        await env.ds.query("INSERT INTO sqlc_typeorm_orders (customer_id, total) VALUES (1, 5)");
      });

      beforeEach(async () => {
        await reset(stats);
        recording.sent.length = 0;
      });

      after(async () => {
        Error.stackTraceLimit = stackTraceLimit;
        await env.ds?.destroy();
        await stats?.end();
      });

      body(env);
    });
  }
}

/** Asserts the call site (see `site`) and driver Query Doctor reads from `tags`. */
export function assertFile(tags: Record<string, string>, file: string, marker: string, at: string) {
  assert.strictEqual(tags.file, site(file, marker, at));
  assert.strictEqual(tags.db_driver, "typeorm");
}

/** Asserts the call site (see `site`), `func_name` and driver Query Doctor reads from `tags`. */
export function assertSite(
  tags: Record<string, string>,
  file: string,
  marker: string,
  at: string,
  funcName: string | undefined,
) {
  assertFile(tags, file, marker, at);
  assert.strictEqual(tags.func_name, funcName);
}

/**
 * SPEC.md section 2.2 names a callback after the function that holds it. V8 gives an inline
 * callback no name and no link to that function: the frames below it name the functions that
 * called it, which are not always the one that holds it. The package sends no `func_name` rather
 * than guess, so the tests that check the holder's name are expected to fail.
 */
export const CALLBACK_HOLDER_LIMIT = "expected to fail: V8 does not say which function holds an inline callback";
