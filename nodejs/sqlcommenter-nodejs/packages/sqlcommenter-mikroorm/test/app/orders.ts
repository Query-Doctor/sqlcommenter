// App code the end-to-end tests call. Each `// site:` marks the line a statement must name.

import type { EntityManager } from "@mikro-orm/postgresql";
import { Customer, Order } from "./schema.js";

export class OrderService {
  constructor(private readonly em: EntityManager) {}

  async largeOrders() {
    return await this.em.find(Order, { total: { $gte: 100 } }); // site: largeOrders
  }

  // Returns the promise without awaiting it, which V8 leaves out of the async stack.
  async recentOrders() {
    return this.em.find(Order, { id: { $gt: 0 } }, { orderBy: { id: "desc" } }); // site: recentOrders
  }
}

export async function placeOrder(em: EntityManager, customerId: number, total: number) {
  await em.transactional(async (tx) => { // site: placeOrder.transactional
    const customer = await tx.findOneOrFail(Customer, { id: customerId, name: { $ne: "" } }); // site: placeOrder.find
    tx.create(Order, { total, customer });
  });
}

export async function restock(em: EntityManager, customerId: number) {
  await em.begin();
  try {
    const customer = await em.findOneOrFail(Customer, { id: customerId, name: { $like: "%" } }); // site: restock.find
    em.create(Order, { total: 7, customer });
    await em.commit(); // site: restock.commit
  } catch (error) {
    await em.rollback();
    throw error;
  }
}

export async function addOrder(em: EntityManager, customerId: number) {
  em.create(Order, { total: 42, customer: customerId });
  await em.flush(); // site: addOrder
}

export async function refund(em: EntityManager, customerId: number) {
  await em.transactional(async (outer) => {
    await outer.transactional(async (inner) => { // site: refund.savepoint
      await inner.count(Order, { total: { $lt: 0 } }); // site: refund.count
      inner.create(Order, { total: -5, customer: customerId });
    });
  });
}

export async function totalAfterWait(em: EntityManager) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  return await em.count(Order, { total: { $lte: 1000 } }); // site: totalAfterWait
}

async function buildReport(em: EntityManager) {
  return await em.find(Customer, { name: { $ilike: "a%" } }); // site: buildReport
}

/** Starts a task on a later turn of the event loop, the way a job runner does. */
export function startReport(em: EntityManager): Promise<Customer[]> {
  return new Promise((resolve, reject) => {
    setImmediate(() => {
      buildReport(em).then(resolve, reject);
    });
  });
}

export async function customerOfOrder(em: EntityManager, orderId: number) {
  const order = await em.findOneOrFail(Order, { id: orderId, total: { $ne: 0 } });
  return await order.customer.load(); // site: customerOfOrder
}

/** The N+1: one query per customer, each sent by the loop that touched `orders`. */
export async function orderCounts(em: EntityManager) {
  const customers = await em.find(Customer, { id: { $gt: 0 } });
  const counts: number[] = [];
  for (const customer of customers) {
    await customer.orders.load(); // site: orderCounts
    counts.push(customer.orders.length);
  }
  return counts;
}

export async function findForInvoice(em: EntityManager, id: number) {
  return await em.findOne(Customer, { id }); // site: findForInvoice
}

export async function findForShipping(em: EntityManager, id: number) {
  return await em.findOne(Customer, { id }); // site: findForShipping
}

export async function backendPid(em: EntityManager) {
  const [row] = await em.getConnection().execute("select pg_backend_pid() as pid"); // site: backendPid
  return row.pid as number;
}

export async function countOrdersRaw(em: EntityManager) {
  return await em.getConnection().execute("select count(*) as n from sqlc_mikro_orders;"); // site: countOrdersRaw
}

export async function maxTotalCommented(em: EntityManager) {
  return await em.getConnection().execute("select max(total) as m from sqlc_mikro_orders /* reporting */"); // site: maxTotalCommented
}

export async function sumTotals(em: EntityManager) {
  return await em.execute("select sum(total) as s from sqlc_mikro_orders;"); // site: sumTotals
}
