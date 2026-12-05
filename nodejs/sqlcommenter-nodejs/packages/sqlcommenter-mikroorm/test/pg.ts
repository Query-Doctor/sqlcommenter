// Reads what Postgres stored, the way Query Doctor reads it. Nothing here runs while
// MikroORM builds a statement, so none of these frames can be taken for the caller.

import { readFileSync } from "node:fs";
import pg from "pg";

const PG = process.env.SQLCOMMENTER_PG;

// CI sets SQLCOMMENTER_REQUIRE_PG, so a missing database fails the run instead of
// skipping every end-to-end test and passing.
if (!PG && process.env.SQLCOMMENTER_REQUIRE_PG) {
  throw new Error("SQLCOMMENTER_REQUIRE_PG is set but SQLCOMMENTER_PG is not");
}

/** `postgres://…` of a Postgres with pg_stat_statements loaded, or undefined to skip. */
export const url = PG && `postgres://${PG}`;

export type Tags = Record<string, string>;

/**
 * Query Doctor's reading of a trailing comment (SPEC.md section 3): the last comment
 * at the end, split on `,` then `=`, quotes stripped, `\'` unescaped, percent-decoded.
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

export type Site = { path: string; line: number; column: number };

/**
 * The call site marked `// site: <marker>` in `file`: its 1-based line, and the
 * 1-based column where `at` starts on it. V8 places an async frame at its `await`,
 * and a synchronous frame at the method it calls.
 */
export function site(file: string, marker: string, at: string): Site {
  const lines = readFileSync(file, "utf8").split("\n");
  const index = lines.findIndex((line) => line.endsWith(`// site: ${marker}`));
  if (index < 0) {
    throw new Error(`// site: ${marker} not found in ${file}`);
  }
  const column = lines[index].indexOf(at);
  if (column < 0) {
    throw new Error(`${at} not found on the line marked ${marker}`);
  }
  return { path: file, line: index + 1, column: column + 1 };
}

/** Splits a `file` tag into path, line and column. */
export function callSite(fileTag: string | undefined): Site {
  const match = /^(.*):(\d+):(\d+)$/.exec(fileTag ?? "");
  if (!match) {
    throw new Error(`not path:line:column: ${fileTag}`);
  }
  return { path: match[1], line: Number(match[2]), column: Number(match[3]) };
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
  return rows.map((row) => row.query as string);
}
