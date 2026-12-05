// App code for the Postgres tests. Each query sits on a line marked `site:`.

import type { DataSource } from "typeorm";
import { Customer, Order } from "./entities.js";

export class ReportService {
  constructor(private readonly ds: DataSource) {}

  async totalAfterWait() {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return await this.ds.getRepository(Order).sum("total"); // site: totalAfterWait
  }

  countInTimer(): Promise<number> {
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        this.ds.getRepository(Order).count().then(resolve, reject); // site: countInTimer
      }, 1);
    });
  }

  async loadBoth() {
    return await Promise.all([
      this.ds.getRepository(Order).findBy({ total: 1 }), // site: loadBoth.orders
      this.ds.getRepository(Customer).findBy({ name: "nobody" }), // site: loadBoth.customers
    ]);
  }

  async customerNameOf(orderId: number) {
    const order = await this.ds.getRepository(Order).findOneByOrFail({ id: orderId }); // site: customerNameOf.order
    const customer = await order.customer; // site: customerNameOf.customer
    return customer.name;
  }
}
