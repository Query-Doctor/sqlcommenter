// End to end on Postgres 17: drizzle on node-postgres and on postgres-js sends the comment, and
// the test reads back what pg_stat_statements stored (or, where it keeps only the first text of
// a statement, what the driver sent) and decodes it the way Query Doctor does.
//
// Set SQLCOMMENTER_PG to `user:password@host:port/db` of a Postgres with pg_stat_statements
// loaded. Without it these tests are skipped, unless SQLCOMMENTER_REQUIRE_PG=1 (set in CI).
// They reset pg_stat_statements, which is cluster-wide, so they all live in this one file and
// run one at a time; point them at a server nothing else uses.

import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { connectStats, readTags, resetStats, site, stored, url, type Tags } from "./postgres/pg.js";
import { drivers, type Opened } from "./postgres/drivers.js";
import { DDL } from "./postgres/schema.js";
import {
  countBothConcurrently,
  dropEmptyLines,
  listOrders,
  orderTotalAfterWait,
  placeOrder,
  repriceInTransaction,
} from "./postgres/app/orders.js";
import { findCustomer } from "./postgres/app/customers.js";

const ORDERS = fileURLToPath(new URL("./postgres/app/orders.ts", import.meta.url));
const CUSTOMERS = fileURLToPath(new URL("./postgres/app/customers.ts", import.meta.url));

const CUSTOMER_BY_ID = `select "id", "name" from "sqlc_drizzle_customers" where%`;

for (const driver of drivers) {
  describe(`drizzle on ${driver.name} and Postgres`, { skip: !url && "SQLCOMMENTER_PG is not set" }, () => {
    let opened: Opened;
    let stats: pg.Client;
    let stackTraceLimit: number;

    /** The tags Query Doctor reads from the one stored statement matching `pattern`. */
    async function storedTags(pattern: string): Promise<Tags> {
      const texts = await stored(stats, pattern);
      assert.strictEqual(texts.length, 1, `statements matching ${pattern}: ${JSON.stringify(texts)}`);
      return readTags(texts[0]);
    }

    before(async () => {
      // An app runs with Node's default of 10 frames; the caller has to be found within them.
      stackTraceLimit = Error.stackTraceLimit;
      Error.stackTraceLimit = 10;
      stats = await connectStats();
      await stats.query(DDL);
      opened = await driver.open(url!, 2);
    });

    beforeEach(async () => {
      await resetStats(stats);
      opened.sent.length = 0;
    });

    after(async () => {
      Error.stackTraceLimit = stackTraceLimit;
      await opened?.close();
      await stats?.end();
    });

    test("names the function and exact line of each of two call sites in two files", async () => {
      await listOrders(opened.db);
      await findCustomer(opened.db, 1);

      const listed = await storedTags(`select "id", "total" from "sqlc_drizzle_orders" where%`);
      assert.strictEqual(listed.file, site(ORDERS, "listOrders", "select("));
      assert.strictEqual(listed.func_name, "listOrders");
      assert.strictEqual(listed.db_driver, "drizzle");

      const found = await storedTags(CUSTOMER_BY_ID);
      assert.strictEqual(found.file, site(CUSTOMERS, "findCustomer", "select("));
      assert.strictEqual(found.func_name, "findCustomer");
    });

    test("names the line of a query sent after the app awaits", async () => {
      await orderTotalAfterWait(opened.db);

      const tags = await storedTags("%sum(%");
      assert.strictEqual(tags.file, site(ORDERS, "orderTotalAfterWait", "select("));
      assert.strictEqual(tags.func_name, "orderTotalAfterWait");
    });

    // Without the transaction handle patched, these statements carry only db_driver.
    test("names the line of each query in a transaction callback, before and after an await", async () => {
      await placeOrder(opened.db, 1);

      const inserted = await storedTags(`insert into "sqlc_drizzle_orders"%`);
      assert.strictEqual(inserted.file, site(ORDERS, "placeOrder.insert", "insert("));
      // Built after `await sleep(5)`: the callback resumed from Node's task queue.
      const afterWait = await storedTags(`insert into "sqlc_drizzle_order_lines"%`);
      assert.strictEqual(afterWait.file, site(ORDERS, "placeOrder.afterWait", "insert("));
    });

    // SPEC.md 2.2 names a closure after the function that holds it. V8 reports no lexical
    // parent, only the frames below on the stack, and those name the closure's caller: a
    // closure made in `makeLoader` and run from `useLoader` would be named `useLoader`. So
    // the arrow's queries go without func_name rather than with a name that can be wrong.
    test(
      "names a transaction arrow after the function holding it",
      { todo: "V8 exposes no lexical parent of an anonymous function" },
      async () => {
        await placeOrder(opened.db, 1);

        const inserted = await storedTags(`insert into "sqlc_drizzle_orders"%`);
        assert.strictEqual(inserted.func_name, "placeOrder");
      },
    );

    test("names the function of a query in a named transaction callback", async () => {
      await repriceInTransaction(opened.db);

      const tags = await storedTags(`update "sqlc_drizzle_orders"%`);
      assert.strictEqual(tags.file, site(ORDERS, "repriceOrders", "update("));
      assert.strictEqual(tags.func_name, "repriceOrders");
    });

    test("names the line of a query in a nested transaction (savepoint)", async () => {
      await dropEmptyLines(opened.db);

      const tags = await storedTags(`delete from "sqlc_drizzle_order_lines"%`);
      assert.strictEqual(tags.file, site(ORDERS, "dropEmptyLines.delete", "delete("));
    });

    test("keeps each of two concurrent transactions' call sites apart", async () => {
      await countBothConcurrently(opened.db);

      const ordersCount = await storedTags(`select count(*) from "sqlc_drizzle_orders"%`);
      assert.strictEqual(ordersCount.file, site(ORDERS, "countOrdersInTransaction", "select("));
      assert.strictEqual(ordersCount.func_name, "countOrdersInTransaction");
      const linesCount = await storedTags(`select count(*) from "sqlc_drizzle_order_lines"%`);
      assert.strictEqual(linesCount.file, site(ORDERS, "countLinesInTransaction", "select("));
      assert.strictEqual(linesCount.func_name, "countLinesInTransaction");
    });

    if (driver.drizzleSendsTransactionControl) {
      // drizzle sends `commit` and `release savepoint` after awaiting the callback, so the only
      // frames above them are its own, Node's task queue and the app's awaiting frame. These
      // statements are the ones that carried `node:internal/process/task_queues` before Node's
      // frames were skipped.
      test("names the app's awaiting line on the commit and savepoint release drizzle sends", async () => {
        await repriceInTransaction(opened.db);
        const commit = await storedTags("commit%");
        assert.strictEqual(commit.file, site(ORDERS, "repriceInTransaction", "await"));
        assert.strictEqual(commit.func_name, "repriceInTransaction");

        await resetStats(stats);
        await dropEmptyLines(opened.db);
        const release = await storedTags("release savepoint%");
        assert.strictEqual(release.file, site(ORDERS, "dropEmptyLines.savepoint", "await"));
      });

      // drizzle sends `begin` and `savepoint` before the app's callback runs and before the
      // handle is patched; no app frame is known to the integration then.
      test("sends no file on the begin and savepoint drizzle sends", async () => {
        await dropEmptyLines(opened.db);
        assert.deepStrictEqual(await storedTags("begin%"), { db_driver: "drizzle" });
        assert.deepStrictEqual(await storedTags("savepoint%"), { db_driver: "drizzle" });
      });
    } else {
      // Read from what the driver sent: a savepoint postgres-js runs again as a statement it
      // already prepared on the connection is not recorded again by pg_stat_statements.
      test("leaves the begin, savepoint and commit the driver sends untagged", async () => {
        await dropEmptyLines(opened.db);
        const control = opened.sent.filter((s) => /^(begin|savepoint|commit)\b/.test(s.text));
        assert.deepStrictEqual(
          control.map((s) => s.text.trim()),
          ["begin", 'savepoint "s0"', "commit"],
        );
      });
    }

    test("names no library or runtime frame on any statement", async () => {
      await placeOrder(opened.db, 2);
      await dropEmptyLines(opened.db);
      await countBothConcurrently(opened.db);

      const { rows } = await stats.query<{ query: string }>(
        "SELECT query FROM pg_stat_statements WHERE query LIKE '%db_driver=%' AND query NOT LIKE '%pg_stat_statements%'",
      );
      assert.ok(rows.length > 0);
      for (const { query } of rows) {
        const file = readTags(query).file;
        if (file !== undefined) {
          assert.ok(file.startsWith(`${ORDERS}:`), `${query} names ${file}`);
        }
      }
    });
  });
}

// drizzle's relational queries load eagerly (`with`); it has no lazy-loaded relation to test.
// drizzle has only the callback form of a transaction; there is no begin/commit API to test.
