// Reads what Postgres stored, the way Query Doctor reads it.

import { readFileSync } from "node:fs";
import pg from "pg";

const PG = process.env.SQLCOMMENTER_PG;

/**
 * `postgres://` + SQLCOMMENTER_PG (`user:password@host:port/db`), or undefined when unset.
 * CI sets SQLCOMMENTER_REQUIRE_PG=1 so a missing database fails the run instead of skipping it.
 */
export const url = PG ? `postgres://${PG}` : undefined;
if (!url && process.env.SQLCOMMENTER_REQUIRE_PG === "1") {
  throw new Error("SQLCOMMENTER_REQUIRE_PG=1 but SQLCOMMENTER_PG is not set");
}

export type Tags = Record<string, string>;

/**
 * Query Doctor's reading of a trailing comment (SPEC.md section 3): the last comment at the
 * end, split on `,` then `=`, quotes stripped, `\'` unescaped, percent-decoded.
 */
export function readTags(text: string): Tags {
  let end = text.trimEnd();
  if (end.endsWith(";")) {
    end = end.slice(0, -1).trimEnd();
  }
  if (!end.endsWith("*/")) {
    return {};
  }
  const body = end.slice(end.lastIndexOf("/*") + 2, -2);
  const tags: Tags = {};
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

/**
 * The `file` tag a call on the line marked `// site: <marker>` must carry: the absolute path,
 * the 1-based line, and the 1-based column where `anchor` starts. V8 reports a call such as
 * `tx.insert(...)` at the property name (`insert(`), and an `await`ed frame at its `await`.
 */
export function site(file: string, marker: string, anchor: string): string {
  const lines = readFileSync(file, "utf8").split("\n");
  const index = lines.findIndex((line) => line.endsWith(`// site: ${marker}`));
  if (index < 0) {
    throw new Error(`site: ${marker} not found in ${file}`);
  }
  const column = lines[index].indexOf(anchor);
  if (column < 0) {
    throw new Error(`${anchor} not on the line of site: ${marker}`);
  }
  return `${file}:${index + 1}:${column + 1}`;
}

/** A connection for reading pg_stat_statements, outside the drivers under test. */
export async function connectStats(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
  return client;
}

export async function resetStats(client: pg.Client) {
  await client.query("SELECT pg_stat_statements_reset()");
}

/**
 * The texts pg_stat_statements stored for statements matching `pattern`, an ILIKE pattern.
 * It keeps one text per statement, the first it saw, so two texts of one statement that differ
 * only in their comment are stored once.
 */
export async function stored(client: pg.Client, pattern: string): Promise<string[]> {
  const { rows } = await client.query<{ query: string }>(
    `SELECT query FROM pg_stat_statements
     WHERE query ILIKE $1 AND query NOT LIKE '%pg_stat_statements%'
       AND dbid = (SELECT oid FROM pg_database WHERE datname = current_database())`,
    [pattern],
  );
  return rows.map((row) => row.query);
}
