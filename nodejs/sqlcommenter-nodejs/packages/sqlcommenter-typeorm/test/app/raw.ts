// App code for the Postgres tests. Each query sits on a line marked `site:`.

import type { DataSource } from "typeorm";

export async function countOver(ds: DataSource, total: number) {
  return await ds.query("SELECT count(*) AS n FROM sqlc_typeorm_orders WHERE total > $1;", [total]); // site: countOver
}

export const TAGGED = "SELECT count(*) AS tagged FROM sqlc_typeorm_orders /*app='reports'*/";

export async function countTagged(ds: DataSource) {
  return await ds.query(TAGGED); // site: countTagged
}

/**
 * Has TypeORM send a query with no app function on the stack, the way a scheduler in a framework
 * would: a promise reaction calls DataSource.query directly from Node's microtask queue, and no
 * async function awaits it, so V8 adds no app frame below it either. Calls `done` once it ran.
 */
export function queryWithNoAppFrame(ds: DataSource, done: (error?: unknown) => void) {
  const sql = "SELECT count(*) AS no_app_frame FROM sqlc_typeorm_customers";
  new Promise((resolve) => setTimeout(resolve, 1)).then(ds.query.bind(ds, sql, [])).then(() => done(), done);
}
