"use strict";

// Reads what pg_stat_statements stored, the way Query Doctor reads it.

const fs = require("node:fs");
const { Client } = require("pg");

const PG = process.env.SQLCOMMENTER_PG;
const url = PG && `postgres://${PG}`;

/**
 * Query Doctor's reading of a trailing comment (SPEC.md section 3): the last
 * comment at the end, split on `,` then `=`, quotes stripped, `\'` unescaped,
 * percent-decoded.
 */
function readTags(text) {
    let end = text.trimEnd();
    if (end.endsWith(";"))
        end = end.slice(0, -1).trimEnd();
    if (!end.endsWith("*/"))
        return {};
    const body = end.slice(end.lastIndexOf("/*") + 2, -2);
    const tags = {};
    for (const pair of body.split(",")) {
        const [key, value] = pair.split("=");
        if (!key || !value)
            continue;
        const unquoted = value.replace(/^'/, "").replace(/'$/, "");
        tags[decodeURIComponent(key.replace(/\\'/g, "'"))] = decodeURIComponent(unquoted.replace(/\\'/g, "'"));
    }
    return tags;
}

/** The 1-based line of `file` holding `marker`, such as `// site: listOrders`. */
function lineOf(file, marker) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    const index = lines.findIndex((line) => line.includes(marker));
    if (index < 0)
        throw new Error(`${marker} not found in ${file}`);
    return index + 1;
}

/** Splits a `file` tag into its path and line, dropping the column. */
function callSite(fileTag) {
    const match = /^(.*):(\d+):\d+$/.exec(fileTag);
    if (!match)
        throw new Error(`not path:line:column: ${fileTag}`);
    return { path: match[1], line: Number(match[2]) };
}

async function connect() {
    const client = new Client({ connectionString: url });
    await client.connect();
    await client.query("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
    return client;
}

async function reset(client) {
    await client.query("SELECT pg_stat_statements_reset()");
}

/** The stored texts of the statements matching `pattern`, an ILIKE pattern. */
async function stored(client, pattern) {
    const { rows } = await client.query(
        "SELECT query FROM pg_stat_statements WHERE query ILIKE $1 AND query NOT LIKE '%pg_stat_statements%'",
        [pattern],
    );
    return rows.map((row) => row.query);
}

module.exports = { url, readTags, lineOf, callSite, connect, reset, stored };
