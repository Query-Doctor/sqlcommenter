"use strict";

// End to end: the comment reaches Postgres 17 and Query Doctor reads the call site
// from what pg_stat_statements stored. Set SQLCOMMENTER_PG to
// `user:password@host:port/db` of a Postgres with pg_stat_statements loaded;
// without it these tests are skipped.

const path = require("node:path");
const express = require("express");
const { expect } = require("chai");
const Knex = require("knex");
const { wrapMainKnexAsMiddleware } = require("../index");
const pg = require("./pg-stat-statements");
// Imported the way an app imports them: V8 names a function called as `listOrders()`
// `Object.listOrders` when the query is sent before the first await.
const { listOrders, orderTotalAfterWait, placeOrder, countLargeOrders } = require("./app/orders");
const { findCustomer } = require("./app/customers");

const ORDERS = path.join(__dirname, "app", "orders.js");
const CUSTOMERS = path.join(__dirname, "app", "customers.js");
const DRIVER = `knex:${require("knex/package").version}`;

(pg.url ? describe : describe.skip)("Knex on Postgres", function () {
    this.timeout(20000);

    let knex;
    let stats;
    let middleware;
    let stackTraceLimit;

    // The tags Query Doctor reads from the one stored statement matching `pattern`.
    async function storedTags(pattern) {
        const texts = await pg.stored(stats, pattern);
        expect(texts, `statements matching ${pattern}`).to.have.length(1);
        return pg.readTags(texts[0]);
    }

    function expectSite(tags, file, marker) {
        const site = pg.callSite(tags.file);
        expect(site).to.deep.equal({ path: file, line: pg.lineOf(file, `// site: ${marker}`) });
    }

    before(async () => {
        // Mocha raises the limit to Infinity; an app runs with Node's default of 10.
        stackTraceLimit = Error.stackTraceLimit;
        Error.stackTraceLimit = 10;
        middleware = wrapMainKnexAsMiddleware(Knex, { db_driver: true, route: true });
        knex = Knex({ client: "pg", connection: pg.url, pool: { min: 1, max: 2 } });
        stats = await pg.connect();
        await knex.schema.dropTableIfExists("sqlc_knex_orders");
        await knex.schema.dropTableIfExists("sqlc_knex_customers");
        await knex.schema.createTable("sqlc_knex_customers", (t) => {
            t.increments("id");
            t.text("name");
        });
        await knex.schema.createTable("sqlc_knex_orders", (t) => {
            t.increments("id");
            t.integer("customer_id").references("sqlc_knex_customers.id");
            t.integer("total");
        });
        await knex("sqlc_knex_customers").insert({ id: 1, name: "Ada" });
    });

    beforeEach(() => pg.reset(stats));

    after(async () => {
        Error.stackTraceLimit = stackTraceLimit;
        if (knex)
            await knex.destroy();
        if (stats)
            await stats.end();
    });

    it("names each of two app functions in two files", async () => {
        await listOrders(knex);
        await findCustomer(knex, 1);

        const listed = await storedTags("%FROM \"sqlc_knex_orders\" where%");
        expectSite(listed, ORDERS, "listOrders");
        expect(listed.func_name).to.equal("listOrders");
        expect(listed.db_driver).to.equal(DRIVER);

        const found = await storedTags("%FROM \"sqlc_knex_customers\"%");
        expectSite(found, CUSTOMERS, "findCustomer");
        expect(found.func_name).to.equal("findCustomer");
    });

    it("names the app function of a query sent after an await", async () => {
        await orderTotalAfterWait(knex);

        const tags = await storedTags("%sum(\"total\")%");
        expectSite(tags, ORDERS, "orderTotalAfterWait");
        expect(tags.func_name).to.equal("orderTotalAfterWait");
    });

    it("names the line of a query inside a transaction", async () => {
        await placeOrder(knex, 1);

        const tags = await storedTags("insert into \"sqlc_knex_orders\"%");
        expectSite(tags, ORDERS, "placeOrder");
        // The transaction callback is an anonymous arrow, so there is no name to send.
        expect(tags).not.to.have.property("func_name");
    });

    it("tags raw SQL with a bound parameter, the comment holding no placeholder", async () => {
        await countLargeOrders(knex, 1);

        const [text] = await pg.stored(stats, "%count(*) AS n%");
        expect(text).to.match(/WHERE total > \$1 \/\*/);
        const tags = pg.readTags(text);
        expectSite(tags, ORDERS, "countLargeOrders");
        expect(tags.func_name).to.equal("countLargeOrders");
    });

    it("adds the route pattern, '?' included, for a query in a request", async () => {
        const app = express();
        app.use(middleware);
        app.get("/customers/:id?", async (req, res) => {
            res.json(await findCustomer(knex, Number(req.params.id || 1)));
        });
        const server = app.listen(0);
        try {
            const response = await fetch(`http://127.0.0.1:${server.address().port}/customers/1`);
            expect(response.status).to.equal(200);
        } finally {
            server.close();
        }

        const tags = await storedTags("%FROM \"sqlc_knex_customers\"%");
        expect(tags.route).to.equal("/customers/:id?");
        expectSite(tags, CUSTOMERS, "findCustomer");
    });
});
