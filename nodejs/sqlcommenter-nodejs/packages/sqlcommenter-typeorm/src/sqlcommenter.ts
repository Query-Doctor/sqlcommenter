export type Tag = [string, string];

function escapeMetaCharacters(value: string): string {
  return value.replaceAll("'", "\\'");
}

function serializeKey(key: string): string {
  return escapeMetaCharacters(encodeURIComponent(key));
}

function serializeValue(value: unknown): string {
  const encoded = encodeURIComponent(String(value));
  const metaEscaped = escapeMetaCharacters(encoded);
  const final = `'${metaEscaped}'`;
  return final;
}

function sort(kvPairs: string[]): string[] {
  return kvPairs.sort((a, b) => a.localeCompare(b));
}

export function serializeTags(tags: Tag[]): string {
  const parts: string[] = [];
  for (const [k, v] of tags) {
    // An empty value names nothing, so it is left out rather than sent as ''.
    if (v === "") continue;
    try {
      const key = serializeKey(k);
      const value = serializeValue(v);
      parts.push(`${key}=${value}`);
    } catch (e) {
      // ignore errors in serialization and skip pair
      console.error("Error encoding key", e);
    }
  }
  if (parts.length === 0) {
    return "";
  }
  const sorted = sort(parts);
  const concatenated = sorted.join(",");
  return `/*${concatenated}*/`;
}

/**
 * Checks if the query already has a TRAILING SQL comment (i.e. sqlcommenter tags
 * already appended). Unlike the drizzle version which checks for `* /` anywhere,
 * this only checks the end of the query so that TypeORM's QueryBuilder.comment()
 * (which prepends comments) doesn't prevent us from appending sqlcommenter tags.
 */
export function alreadyHasTrailingComment(sql: string): boolean {
  let end = sql.trimEnd();
  if (end.endsWith(";")) {
    end = end.slice(0, -1).trimEnd();
  }
  return end.endsWith("*/");
}

/**
 * Appends the tags to a statement. A trailing `;` stays last: with the comment after
 * it, Postgres records the statement without the comment (pg_stat_statements drops it).
 * A statement with no trailing `;` gets exactly `sql + comment`, as before.
 */
export function appendComment(sql: string, comment: string): string {
  const end = sql.trimEnd();
  if (!end.endsWith(";")) {
    return sql + comment;
  }
  return `${end.slice(0, -1).trimEnd()}${comment};`;
}
