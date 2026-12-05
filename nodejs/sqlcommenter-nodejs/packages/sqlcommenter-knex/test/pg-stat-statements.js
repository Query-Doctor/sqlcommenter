"use strict";

// Reads what pg_stat_statements stored, the way Query Doctor reads it.

const fs = require("node:fs");
const { Client } = require("pg");

const PG = process.env.SQLCOMMENTER_PG;
const url = PG && `postgres://${PG}`;

/**
 * `describe` when a database is configured, else `describe.skip`. CI sets
 * SQLCOMMENTER_REQUIRE_PG, and there a missing database fails the run instead of
 * turning it green with nothing tested.
 */
function describeOnPostgres(title, fn) {
    if (!url && process.env.SQLCOMMENTER_REQUIRE_PG)
        throw new Error("SQLCOMMENTER_REQUIRE_PG is set but SQLCOMMENTER_PG is not");
    return (url ? describe : describe.skip)(title, fn);
}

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

/**
 * The call site on the line of `file` marked `// site: <marker>`: its 1-based line,
 * and the 1-based column where `token` starts on it, such as the `await` V8 reports
 * for a function resumed after an await.
 */
function siteOf(file, marker, token) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    const index = lines.findIndex((line) => line.trimEnd().endsWith(`// site: ${marker}`));
    if (index < 0)
        throw new Error(`site ${marker} not found in ${file}`);
    const column = lines[index].indexOf(token);
    if (column < 0)
        throw new Error(`${token} not found on the line of site ${marker}`);
    return { path: file, line: index + 1, column: column + 1 };
}

/** Splits a `file` tag into its path, line and column. */
function callSite(fileTag) {
    const match = /^(.*):(\d+):(\d+)$/.exec(fileTag);
    if (!match)
        throw new Error(`not path:line:column: ${fileTag}`);
    return { path: match[1], line: Number(match[2]), column: Number(match[3]) };
}

/**
 * Records every statement node-postgres sends, with the backend process that
 * received it. pg_stat_statements keeps one text per statement, so only the
 * driver shows what a second call site of the same SQL sent.
 */
function recordDriver() {
    const { Client } = require("pg");
    const query = Client.prototype.query;
    const sent = [];
    Client.prototype.query = function (config, ...rest) {
        const text = typeof config === "string" ? config : config && config.text;
        if (text)
            sent.push({ text, pid: this.processID });
        return query.call(this, config, ...rest);
    };
    return {
        sent,
        stop() {
            Client.prototype.query = query;
        },
    };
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

module.exports = { url, describeOnPostgres, readTags, siteOf, callSite, recordDriver, connect, reset, stored };
