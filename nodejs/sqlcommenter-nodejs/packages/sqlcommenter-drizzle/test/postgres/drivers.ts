// The two Postgres drivers the tests run drizzle on, each with a recorder of the text and
// parameters the driver sent, read below drizzle so it sees what reached the wire.

import pg from "pg";
import postgres from "postgres";
import { drizzle as nodePostgres } from "drizzle-orm/node-postgres";
import { drizzle as postgresJs } from "drizzle-orm/postgres-js";
import { patchDrizzle } from "../../src/index.js";
import { schema, type Db } from "./schema.js";

export type Sent = { text: string; params: unknown[] };

export type Opened = { db: Db; sent: Sent[]; close: () => Promise<void> };

export type Driver = {
  name: string;
  /**
   * True when drizzle itself sends `begin`, `commit` and `savepoint` through the transaction
   * handle (node-postgres). postgres-js sends them from its own `begin()` and `savepoint()`.
   */
  drizzleSendsTransactionControl: boolean;
  open: (url: string, max: number) => Promise<Opened>;
};

export const drivers: Driver[] = [
  {
    name: "node-postgres",
    drizzleSendsTransactionControl: true,
    async open(url, max) {
      const sent: Sent[] = [];
      const pool = new pg.Pool({ connectionString: url, max });
      // Every query drizzle sends, in or out of a transaction, goes through a pooled client's own `query`.
      pool.on("connect", (client) => {
        const query = client.query.bind(client) as (...args: unknown[]) => unknown;
        (client as { query: unknown }).query = (config: unknown, values?: unknown[], ...rest: unknown[]) => {
          const text = typeof config === "string" ? config : (config as { text: string }).text;
          sent.push({ text, params: values ?? [] });
          return query(config, values, ...rest);
        };
      });
      const db = patchDrizzle(nodePostgres(pool, { schema })) as unknown as Db;
      return { db, sent, close: () => pool.end() };
    },
  },
  {
    name: "postgres-js",
    drizzleSendsTransactionControl: false,
    async open(url, max) {
      const sent: Sent[] = [];
      const client = postgres(url, {
        max,
        onnotice: () => {},
        debug: (_connection, text, params) => sent.push({ text, params }),
      });
      const db = patchDrizzle(postgresJs(client, { schema })) as unknown as Db;
      return { db, sent, close: () => client.end() };
    },
  },
];
