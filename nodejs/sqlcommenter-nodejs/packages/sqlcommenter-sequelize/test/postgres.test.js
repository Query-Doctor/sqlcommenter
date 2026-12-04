"use strict";

// End to end: the comment reaches Postgres 17 and Query Doctor reads the call site
// from what pg_stat_statements stored. Set SQLCOMMENTER_PG to
// `user:password@host:port/db` of a Postgres with pg_stat_statements loaded;
// without it these tests are skipped.

const path = require("node:path");
const express = require("express");
const { expect } = require("chai");
const { Sequelize } = require("sequelize");
const { wrapSequelizeAsMiddleware } = require("../index");
const pg = require("./pg-stat-statements");
const { defineModels } = require("./app/models");
// Imported the way an app imports them. Called as `orders.listOrders()`, V8 would print the
// function as `Object.listOrders`, and that is what func_name would hold.
const { listOrders, orderTotalAfterWait, placeOrder, customerOf, countLargeOrders } = require("./app/orders");
const { findCustomer } = require("./app/customers");

const ORDERS = path.join(__dirname, "app", "orders.js");
const CUSTOMERS = path.join(__dirname, "app", "customers.js");
const DRIVER = `sequelize:${Sequelize.version}`;

(pg.url ? describe : describe.skip)("Sequelize on Postgres", function () {
    this.timeout(20000);

    let db;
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
        const sequelize = new Sequelize(pg.url, { logging: false, pool: { min: 1, max: 2 } });
        middleware = wrapSequelizeAsMiddleware(sequelize, { db_driver: true, route: true });
        db = { sequelize, ...defineModels(sequelize) };
        stats = await pg.connect();
        await sequelize.sync({ force: true });
        const customer = await db.Customer.create({ id: 1, name: "Ada" });
        await db.Order.create({ customerId: customer.id, total: 3 });
    });

    beforeEach(() => pg.reset(stats));

    after(async () => {
        Error.stackTraceLimit = stackTraceLimit;
        if (db)
            await db.sequelize.close();
        if (stats)
            await stats.end();
    });

    it("names each of two app functions in two files", async () => {
        await listOrders(db);
        await findCustomer(db, 1);

        const listed = await storedTags("SELECT %FROM \"sqlc_seq_orders\" AS \"Order\" WHERE%");
        expectSite(listed, ORDERS, "listOrders");
        expect(listed.func_name).to.equal("listOrders");
        expect(listed.db_driver).to.equal(DRIVER);

        const found = await storedTags("SELECT %FROM \"sqlc_seq_customers\" AS \"Customer\"%");
        expectSite(found, CUSTOMERS, "findCustomer");
        expect(found.func_name).to.equal("findCustomer");
    });

    it("names the app function of a query sent after an await", async () => {
        await orderTotalAfterWait(db);

        const tags = await storedTags("%sum(\"total\")%");
        expectSite(tags, ORDERS, "orderTotalAfterWait");
        expect(tags.func_name).to.equal("orderTotalAfterWait");
    });

    it("names the line of a query inside a transaction", async () => {
        await placeOrder(db, 1);

        const tags = await storedTags("INSERT INTO \"sqlc_seq_orders\"%");
        expectSite(tags, ORDERS, "placeOrder");
        // The transaction callback is an anonymous arrow, so there is no name to send.
        expect(tags).not.to.have.property("func_name");
    });

    it("names the line that called a lazy association getter", async () => {
        const order = await db.Order.findOne({ where: { total: 3 } });
        await pg.reset(stats);

        await customerOf(order);

        const tags = await storedTags("SELECT %FROM \"sqlc_seq_customers\" AS \"Customer\"%");
        expectSite(tags, ORDERS, "customerOf");
        expect(tags.func_name).to.equal("customerOf");
    });

    it("tags raw SQL ending in ';', with the comment before the ';'", async () => {
        await countLargeOrders(db, 1);

        const [text] = await pg.stored(stats, "%count(*) AS n%");
        expect(text).to.match(/WHERE total > \$1 \/\*.*\*\/$/);
        const tags = pg.readTags(text);
        expectSite(tags, ORDERS, "countLargeOrders");
        expect(tags.func_name).to.equal("countLargeOrders");
    });

    it("adds the route pattern, '?' included, for a query in a request", async () => {
        const app = express();
        app.use(middleware);
        app.get("/customers/:id?", async (req, res) => {
            res.json(await findCustomer(db, Number(req.params.id || 1)));
        });
        const server = app.listen(0);
        try {
            const response = await fetch(`http://127.0.0.1:${server.address().port}/customers/1`);
            expect(response.status).to.equal(200);
        } finally {
            server.close();
        }

        const tags = await storedTags("SELECT %FROM \"sqlc_seq_customers\" AS \"Customer\"%");
        expect(tags.route).to.equal("/customers/:id?");
        expectSite(tags, CUSTOMERS, "findCustomer");
    });
});
