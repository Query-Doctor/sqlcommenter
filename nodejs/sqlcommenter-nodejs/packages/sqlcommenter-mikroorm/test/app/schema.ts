import { Collection, EntitySchema, type Ref } from "@mikro-orm/core";

export class Customer {
  id!: number;
  name!: string;
  orders = new Collection<Order>(this);
}

export class Order {
  id!: number;
  total!: number;
  customer!: Ref<Customer>;
}

export const CustomerSchema = new EntitySchema<Customer>({
  class: Customer,
  tableName: "sqlc_mikro_customers",
  properties: {
    id: { type: "number", primary: true },
    name: { type: "string" },
    orders: { kind: "1:m", entity: () => Order, mappedBy: "customer" },
  },
});

export const OrderSchema = new EntitySchema<Order>({
  class: Order,
  tableName: "sqlc_mikro_orders",
  properties: {
    id: { type: "number", primary: true },
    total: { type: "number" },
    customer: { kind: "m:1", entity: () => Customer, ref: true },
  },
});
