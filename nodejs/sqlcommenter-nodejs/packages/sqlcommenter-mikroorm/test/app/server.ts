import Fastify from "fastify";
import type { MikroORM } from "@mikro-orm/postgresql";
import { sqlcommenterFastify } from "../../src/fastify.js";
import { Order } from "./schema.js";

/** One call site that two routes reach. */
export async function ordersOf(em: MikroORM["em"], customerId: number) {
  return await em.find(Order, { customer: customerId }); // site: ordersOf
}

/**
 * Two routes through `ordersOf`. Each handler waits on `gate` before querying, so a
 * test can hold two requests open at once.
 */
export async function buildServer(orm: MikroORM, gate: () => Promise<void> = async () => {}) {
  const app = Fastify();
  await app.register(sqlcommenterFastify);
  app.get<{ Params: { id: string } }>("/customers/:id/orders", async (request) => {
    await gate();
    return await ordersOf(orm.em.fork(), Number(request.params.id));
  });
  app.get<{ Params: { id: string } }>("/reports/customers/:id", async (request) => {
    await gate();
    return await ordersOf(orm.em.fork(), Number(request.params.id));
  });
  return app;
}
