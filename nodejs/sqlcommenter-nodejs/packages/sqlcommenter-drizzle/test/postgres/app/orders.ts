// App code for the Postgres tests. Each query sits on a line marked `site:`; the tests read the
// expected path, line and column from these markers, so keep each query on its marked line.

import { setTimeout as sleep } from "node:timers/promises";
import { eq, gt, sql } from "drizzle-orm";
import { customers, orderLines, orders, type Db } from "../schema.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export async function listOrders(db: Db) {
  return db.select({ id: orders.id, total: orders.total }).from(orders).where(gt(orders.total, 0)); // site: listOrders
}

export async function orderTotalAfterWait(db: Db) {
  await sleep(5);
  return db.select({ sum: sql<number>`sum(${orders.total})` }).from(orders); // site: orderTotalAfterWait
}

// The transaction callback is an anonymous arrow. The second insert runs after the app awaits,
// so it is built in a callback resumed from Node's task queue.
export async function placeOrder(db: Db, customerId: number) {
  await db.transaction(async (tx) => { // site: placeOrder.transaction
    const [order] = await tx.insert(orders).values({ customerId, total: 5 }).returning({ id: orders.id }); // site: placeOrder.insert
    await sleep(5);
    await tx.insert(orderLines).values({ orderId: order.id, sku: "A-1" }); // site: placeOrder.afterWait
  });
}

async function repriceOrders(tx: Tx) {
  await tx.update(orders).set({ total: 7 }).where(eq(orders.customerId, 1)); // site: repriceOrders
}

// The callback is a named function, so it carries its own func_name.
export async function repriceInTransaction(db: Db) {
  await db.transaction(repriceOrders); // site: repriceInTransaction
}

export async function dropEmptyLines(db: Db) {
  await db.transaction(async (tx) => {
    await tx.transaction(async (savepoint) => { // site: dropEmptyLines.savepoint
      await savepoint.delete(orderLines).where(eq(orderLines.sku, "")); // site: dropEmptyLines.delete
    });
  });
}

async function countOrdersInTransaction(tx: Tx) {
  return tx.select({ n: sql<number>`count(*)` }).from(orders); // site: countOrdersInTransaction
}

async function countLinesInTransaction(tx: Tx) {
  return tx.select({ n: sql<number>`count(*)` }).from(orderLines); // site: countLinesInTransaction
}

// Two transactions in flight at once, each on its own connection.
export async function countBothConcurrently(db: Db) {
  await Promise.all([db.transaction(countOrdersInTransaction), db.transaction(countLinesInTransaction)]);
}

// The same SQL as `findCustomer` in customers.ts, from a second call site.
export async function loadCustomer(db: Db, id: number) {
  return db.select().from(customers).where(eq(customers.id, id)); // site: loadCustomer
}

export async function listCustomerOrders(db: Db, customerId: number) {
  return db.select({ id: orders.id }).from(orders).where(eq(orders.customerId, customerId)); // site: listCustomerOrders
}

export function prepareOrdersOfCustomer(db: Db) {
  return db.select({ id: orders.id }).from(orders).where(eq(orders.customerId, sql.placeholder("id"))).prepare("sqlc_orders_of_customer"); // site: prepareOrdersOfCustomer
}
