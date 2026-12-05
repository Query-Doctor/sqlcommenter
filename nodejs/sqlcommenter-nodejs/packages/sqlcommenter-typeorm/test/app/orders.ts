// App code for the Postgres tests. Each query sits on a line marked `site:`.

import type { DataSource } from "typeorm";
import { Customer, Order } from "./entities.js";

export class OrderService {
  constructor(private readonly ds: DataSource) {}

  async list() {
    return await this.ds.getRepository(Order).find({ order: { id: "ASC" } }); // site: OrderService.list
  }
}

export async function findCustomer(ds: DataSource, id: number) {
  return await ds.getRepository(Customer).findOneBy({ id }); // site: findCustomer
}
