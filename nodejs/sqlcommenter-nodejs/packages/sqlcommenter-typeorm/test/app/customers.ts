// App code for the Postgres tests. Each query sits on a line marked `site:`.

import type { DataSource } from "typeorm";
import { Customer } from "./entities.js";

export class CustomerService {
  constructor(private readonly ds: DataSource) {}

  async byId(id: number) {
    return await this.ds.getRepository(Customer).findOneBy({ id }); // site: CustomerService.byId
  }

  async names() {
    return await this.ds.getRepository(Customer).find({ select: { name: true } }); // site: CustomerService.names
  }
}

export class InvoiceService {
  constructor(private readonly ds: DataSource) {}

  async customer(id: number) {
    return await this.ds.getRepository(Customer).findOneBy({ id }); // site: InvoiceService.customer
  }
}
