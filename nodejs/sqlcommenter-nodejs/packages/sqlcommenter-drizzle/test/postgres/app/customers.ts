// App code for the Postgres tests. Each query sits on a line marked `site:`.

import { eq, sql } from "drizzle-orm";
import { customers, type Db } from "../schema.js";

export async function findCustomer(db: Db, id: number) {
  return db.select().from(customers).where(eq(customers.id, id)); // site: findCustomer
}

export async function countCustomersEndingInSemicolon(db: Db) {
  return db.execute(sql`select count(*) as customer_count from sqlc_drizzle_customers;`); // site: countCustomersEndingInSemicolon
}

export async function countCustomersEndingInLineComment(db: Db) {
  return db.execute(sql`select count(*) as named_count from sqlc_drizzle_customers -- line note`); // site: countCustomersEndingInLineComment
}

export async function listNamesTaggedByApp(db: Db) {
  return db.execute(sql`select name from sqlc_drizzle_customers /* app tags */`);
}
