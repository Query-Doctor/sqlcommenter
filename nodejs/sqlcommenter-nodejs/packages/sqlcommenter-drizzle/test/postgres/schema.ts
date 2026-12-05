import { integer, pgTable, serial, text } from "drizzle-orm/pg-core";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";

export const customers = pgTable("sqlc_drizzle_customers", {
  id: serial("id").primaryKey(),
  name: text("name"),
});

export const orders = pgTable("sqlc_drizzle_orders", {
  id: serial("id").primaryKey(),
  customerId: integer("customer_id"),
  total: integer("total"),
});

export const orderLines = pgTable("sqlc_drizzle_order_lines", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id"),
  sku: text("sku"),
});

export const schema = { customers, orders, orderLines };

/** A drizzle database on either Postgres driver the tests run. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export const DDL = `
  DROP TABLE IF EXISTS sqlc_drizzle_order_lines, sqlc_drizzle_orders, sqlc_drizzle_customers;
  CREATE TABLE sqlc_drizzle_customers (id serial PRIMARY KEY, name text);
  CREATE TABLE sqlc_drizzle_orders (id serial PRIMARY KEY, customer_id integer, total integer);
  CREATE TABLE sqlc_drizzle_order_lines (id serial PRIMARY KEY, order_id integer, sku text);
  INSERT INTO sqlc_drizzle_customers (id, name) VALUES (1, 'Ada'), (2, 'Grace');
`;
