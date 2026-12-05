// The app's entities, built from the TypeORM module under test so one app runs on every version.

type TypeORM = typeof import("typeorm");

export class Customer {
  id!: number;
  name!: string;
}

export class Order {
  id!: number;
  total!: number;
  customerId!: number;
  customer!: Promise<Customer>;
}

export function entities(typeorm: TypeORM) {
  return [
    new typeorm.EntitySchema<Customer>({
      name: "Customer",
      target: Customer,
      tableName: "sqlc_typeorm_customers",
      columns: {
        id: { type: Number, primary: true, generated: true },
        name: { type: String },
      },
    }),
    new typeorm.EntitySchema<Order>({
      name: "Order",
      target: Order,
      tableName: "sqlc_typeorm_orders",
      columns: {
        id: { type: Number, primary: true, generated: true },
        total: { type: Number },
        customerId: { type: Number, name: "customer_id" },
      },
      relations: {
        customer: { type: "many-to-one", target: "Customer", lazy: true, joinColumn: { name: "customer_id" } },
      },
    }),
  ];
}
