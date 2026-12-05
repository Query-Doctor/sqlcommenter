// App code for the Postgres tests. Each query sits on a line marked `site:`.

import type { DataSource } from "typeorm";
import { Order } from "./entities.js";

export class CheckoutService {
  constructor(private readonly ds: DataSource) {}

  async placeInTransaction(customerId: number, total: number) {
    await this.ds.transaction(async (manager) => {
      await manager.insert(Order, { customerId, total }); // site: placeInTransaction
    });
  }

  async placeWithQueryRunner(customerId: number, total: number) {
    const runner = this.ds.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      await runner.manager.save(Order, { customerId, total }); // site: placeWithQueryRunner
      await runner.commitTransaction();
    } finally {
      await runner.release();
    }
  }

  async repriceNested(customerId: number, total: number) {
    await this.ds.transaction(async (outer) => {
      await outer.transaction(async (inner) => {
        await inner.update(Order, { customerId }, { total }); // site: repriceNested
      });
    });
  }
}
