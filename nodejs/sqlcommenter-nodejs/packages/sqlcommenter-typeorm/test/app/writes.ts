// App code for the Postgres tests. Each query sits on a line marked `site:`.

import type { DataSource } from "typeorm";
import { Customer, Order } from "./entities.js";

export class LedgerService {
  constructor(private readonly ds: DataSource) {}

  async record(customerId: number, total: number) {
    await this.ds.getRepository(Order).insert({ customerId, total }); // site: LedgerService.record
  }

  async rename(id: number, name: string) {
    await this.ds.getRepository(Customer).upsert({ id, name }, ["id"]); // site: LedgerService.rename
  }

  async cancel(orderId: number) {
    const order = await this.ds.getRepository(Order).findOneByOrFail({ id: orderId });
    await this.ds.getRepository(Order).remove(order); // site: LedgerService.cancel
  }

  async recordBoth(customerId: number) {
    await Promise.all([
      this.ds.getRepository(Order).insert({ customerId, total: 11 }), // site: recordBoth.first
      this.ds.manager.insert(Order, { customerId, total: 12 }), // site: recordBoth.second
    ]);
  }
}
