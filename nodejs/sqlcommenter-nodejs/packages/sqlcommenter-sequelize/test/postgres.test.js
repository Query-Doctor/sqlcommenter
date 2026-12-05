"use strict";

// End to end: the comment reaches Postgres 17 and Query Doctor reads the call site
// from what pg_stat_statements stored. Set SQLCOMMENTER_PG to
// `user:password@host:port/db` of a Postgres with pg_stat_statements loaded;
// without it these tests are skipped, unless SQLCOMMENTER_REQUIRE_PG is set.
//
// Not tested, since they cannot happen with Sequelize: statement caching mixing
// call sites (Sequelize sends no named prepared statements, and the comment is
// written into the text of every call), and writes flushed at commit (Sequelize
// sends each write when it is awaited). Not covered: transactions passed through
// CLS (Sequelize.useCLS), which needs the cls-hooked package.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const { expect } = require("chai");
const { Sequelize } = require("sequelize");
const { wrapSequelizeAsMiddleware } = require("../index");
const pg = require("./pg-stat-statements");
const { defineModels } = require("./app/models");
// Imported the way an app imports them. Called as `orders.listOrders()`, V8 would print the
// function as `Object.listOrders`, and that is what func_name would hold.
const {
    listOrders,
    orderTotalAfterWait,
    placeOrder,
    placeOrderManually,
    placeOrderWithSavepoint,
    orderWriter,
    placeOrderWith,
    customerOf,
    countLargeOrders,
    countOrdersForReport,
} = require("./app/orders");
const { findCustomer, customerExists } = require("./app/customers");

const ORDERS = path.join(__dirname, "app", "orders.js");
const CUSTOMERS = path.join(__dirname, "app", "customers.js");
const DRIVER = `sequelize:${Sequelize.version}`;

// A library installed in node_modules that sends a query from its own timer, so no app
// frame is on the stack.
function installScheduler() {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sqlc-seq-")), "node_modules", "report-scheduler");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "index.js"), `"use strict";
module.exports = (sequelize, done) => {
    setImmediate(() => sequelize.query("SELECT count(*) AS scheduled FROM sqlc_seq_orders", { type: "SELECT" }).then(() => done(), done));
};
`);
    return require(dir);
}

pg.describeOnPostgres("Sequelize on Postgres", function () {
    this.timeout(20000);

    let db;
    // A second instance with one pooled connection, so every call site in a test shares it.
    // It is not wrapped itself: both instances share the dialect's Query class, which the
    // first wrap patched.
    let single;
    let stats;
    let middleware;
    let stackTraceLimit;

    // The tags Query Doctor reads from the one stored statement matching `pattern`.
    async function storedTags(pattern) {
        const texts = await pg.stored(stats, pattern);
        expect(texts, `statements matching ${pattern}`).to.have.length(1);
        return pg.readTags(texts[0]);
    }

    // Asserts the call site on the line marked `site: <marker>` and the function named for it,
    // the marker itself unless `func` says otherwise (null: none). The column is where `token`
    // starts; the resumed `await` is where V8 places a frame that waited.
    function expectSite(tags, file, marker, { func = marker, token = "await" } = {}) {
        expect(pg.callSite(tags.file)).to.deep.equal(pg.siteOf(file, marker, token));
        if (func === null)
            expect(tags).not.to.have.property("func_name");
        else
            expect(tags.func_name).to.equal(func);
    }

    // Serves `routes`, sends `requests` at once, and returns the statuses. A JSON body is
    // parsed after the middleware, from the request's stream events.
    async function serve(routes, requests) {
        const app = express();
        app.use(middleware);
        app.use(express.json());
        routes(app);
        const server = app.listen(0);
        try {
            const base = `http://127.0.0.1:${server.address().port}`;
            const responses = await Promise.all(requests.map(([method, url, body]) => fetch(base + url, {
                method,
                headers: body && { "content-type": "application/json" },
                body: body && JSON.stringify(body),
            })));
            return responses.map((response) => response.status);
        } finally {
            server.close();
        }
    }

    before(async () => {
        // Mocha raises the limit to Infinity; an app runs with Node's default of 10.
        stackTraceLimit = Error.stackTraceLimit;
        Error.stackTraceLimit = 10;
        const sequelize = new Sequelize(pg.url, { logging: false, pool: { min: 1, max: 2 } });
        middleware = wrapSequelizeAsMiddleware(sequelize, { db_driver: true, route: true, method: true });
        db = { sequelize, ...defineModels(sequelize) };
        const one = new Sequelize(pg.url, { logging: false, pool: { min: 1, max: 1 } });
        single = { sequelize: one, ...defineModels(one) };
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
        if (single)
            await single.sequelize.close();
        if (stats)
            await stats.end();
    });

    describe("call sites", () => {
        it("names each of two app functions in two files", async () => {
            await listOrders(db);
            await findCustomer(db, 1);

            const listed = await storedTags("SELECT %FROM \"sqlc_seq_orders\" AS \"Order\" WHERE%");
            expectSite(listed, ORDERS, "listOrders");
            expect(listed.db_driver).to.equal(DRIVER);

            const found = await storedTags("SELECT %FROM \"sqlc_seq_customers\" AS \"Customer\"%");
            expectSite(found, CUSTOMERS, "findCustomer");
        });

        it("names the app function of a query sent after an await", async () => {
            await orderTotalAfterWait(db);

            const tags = await storedTags("%sum(\"total\")%");
            expectSite(tags, ORDERS, "orderTotalAfterWait");
        });

        it("names the line that called a lazy association getter", async () => {
            const order = await db.Order.findOne({ where: { total: 3 } });
            await pg.reset(stats);

            await customerOf(order);

            const tags = await storedTags("SELECT %FROM \"sqlc_seq_customers\" AS \"Customer\"%");
            expectSite(tags, ORDERS, "customerOf");
        });

        it("sends each call site's own text for the same SQL, and Postgres stores the first", async () => {
            const driver = pg.recordDriver();
            try {
                await findCustomer(db, 1);
                await customerExists(db, 1);
            } finally {
                driver.stop();
            }

            const sent = driver.sent.filter(({ text }) => text.includes("FROM \"sqlc_seq_customers\""));
            expect(sent).to.have.length(2);
            const [first, second] = sent.map(({ text }) => pg.readTags(text));
            expectSite(first, CUSTOMERS, "findCustomer");
            expectSite(second, CUSTOMERS, "customerExists");

            // pg_stat_statements keeps the first text it records for a statement (SPEC.md
            // section 3), so the second call site's tags never reach it.
            const stored = await storedTags("SELECT %FROM \"sqlc_seq_customers\" AS \"Customer\"%");
            expectSite(stored, CUSTOMERS, "findCustomer");
        });

        it("keeps each call site's tags on one reused pooled connection", async () => {
            const driver = pg.recordDriver();
            try {
                await listOrders(single);
                await findCustomer(single, 1);
            } finally {
                driver.stop();
            }

            // Sequelize checks the server version on a connection of its own first.
            const tagged = driver.sent.filter(({ text }) => text.includes("func_name="));
            expect(tagged).to.have.length(2);
            expect(tagged[0].pid, "backend process").to.equal(tagged[1].pid);
            expectSite(await storedTags("SELECT %FROM \"sqlc_seq_orders\" AS \"Order\" WHERE%"), ORDERS, "listOrders");
            expectSite(await storedTags("SELECT %FROM \"sqlc_seq_customers\" AS \"Customer\"%"), CUSTOMERS, "findCustomer");
        });

        it("sends no file for a query a library sends from its own timer", async () => {
            const schedule = installScheduler();
            // A callback, not a promise the test awaits: V8 would add the awaiting test frame
            // to the query's async stack.
            await new Promise((resolve, reject) => schedule(db.sequelize, (err) => (err ? reject(err) : resolve())));

            // A path in node_modules is not a call site.
            const tags = await storedTags("%count(*) AS scheduled%");
            expect(tags).not.to.have.property("file");
            expect(tags).not.to.have.property("func_name");
            expect(tags.db_driver).to.equal(DRIVER);
        });
    });

    describe("transactions", () => {
        it("names the line and function of a query in a transaction callback", async () => {
            await placeOrder(db, 1);

            const tags = await storedTags("INSERT INTO \"sqlc_seq_orders\"%");
            // SPEC.md 2.2: a closure is named after the function that holds it.
            expectSite(tags, ORDERS, "placeOrder");

            const begin = await storedTags("START TRANSACTION%");
            expectSite(begin, ORDERS, "placeOrderBegin", { func: "placeOrder" });
        });

        it("names the line and function of a query in a transaction the app commits", async () => {
            await placeOrderManually(db, 1);

            const tags = await storedTags("INSERT INTO \"sqlc_seq_orders\"%");
            expectSite(tags, ORDERS, "placeOrderManually");

            const commit = await storedTags("COMMIT%");
            expectSite(commit, ORDERS, "commitOrder", { func: "placeOrderManually" });
        });

        it("names the line and function of a query in a savepoint", async () => {
            await placeOrderWithSavepoint(db, 1);

            const tags = await storedTags("INSERT INTO \"sqlc_seq_orders\"%");
            expectSite(tags, ORDERS, "placeOrderWithSavepoint");
        });

        it("sends no func_name for a callback another function passes to the transaction", async () => {
            await placeOrderWith(db, orderWriter(db, 1));

            const tags = await storedTags("INSERT INTO \"sqlc_seq_orders\"%");
            // orderWriter holds the callback but is on no stack by then, and placeOrderWith,
            // which is, does not hold it: no name is better than a wrong one.
            expectSite(tags, ORDERS, "orderWriter", { func: null });
        });
    });

    describe("placement", () => {
        it("puts the comment before a trailing ';'", async () => {
            await countLargeOrders(db, 1);

            const [text] = await pg.stored(stats, "%count(*) AS n%");
            expect(text).to.match(/WHERE total > \$1 \/\*.*\*\/$/);
            const tags = pg.readTags(text);
            expectSite(tags, ORDERS, "countLargeOrders");
        });

        it("sends a statement that already ends in a comment unchanged", async () => {
            await countOrdersForReport(db);

            const texts = await pg.stored(stats, "%count(*) AS n FROM sqlc_seq_orders%");
            expect(texts).to.deep.equal(["SELECT count(*) AS n FROM sqlc_seq_orders /* report */"]);
        });
    });

    describe("request keys", () => {
        it("adds the route pattern, '?' included, for a query in a request", async () => {
            const statuses = await serve((app) => {
                app.get("/customers/:id?", async (req, res) => {
                    res.json(await findCustomer(db, Number(req.params.id || 1)));
                });
            }, [["GET", "/customers/1"]]);
            expect(statuses).to.deep.equal([200]);

            const tags = await storedTags("SELECT %FROM \"sqlc_seq_customers\" AS \"Customer\"%");
            expect(tags.route).to.equal("/customers/:id?");
            expect(tags.method).to.equal("GET");
            expectSite(tags, CUSTOMERS, "findCustomer");
        });

        it("sends each route's own pattern through one call site, and none outside a request", async () => {
            const routes = (app) => {
                app.get("/customers/:id", async (req, res) => res.json(await findCustomer(single, 1)));
                app.post("/orders/:id/customer", async (req, res) => res.json(await findCustomer(single, 1)));
            };
            const driver = pg.recordDriver();
            try {
                await serve(routes, [["GET", "/customers/1"]]);
                await serve(routes, [["POST", "/orders/9/customer", { note: "a body" }]]);
                // The pooled connection was used in a request; this query is not in one.
                await findCustomer(single, 1);
            } finally {
                driver.stop();
            }

            const sent = driver.sent
                .filter(({ text }) => text.includes("FROM \"sqlc_seq_customers\""))
                .map(({ text }) => pg.readTags(text));
            expect(sent.map(({ route, method }) => ({ route, method }))).to.deep.equal([
                { route: "/customers/:id", method: "GET" },
                { route: "/orders/:id/customer", method: "POST" },
                { route: undefined, method: undefined },
            ]);
            for (const tags of sent)
                expectSite(tags, CUSTOMERS, "findCustomer");
        });

        it("keeps each of two concurrent requests' own route", async () => {
            // The first request in creates a promise that both await, the way requests share a
            // cached lookup, and the second resolves it. Both then query on one shared connection.
            let bothIn;
            let release;
            const whenBothIn = (query) => async (req, res, next) => {
                try {
                    if (bothIn)
                        release();
                    else
                        bothIn = new Promise((resolve) => (release = resolve));
                    await bothIn;
                    res.json(await query());
                } catch (err) {
                    next(err);
                }
            };
            const statuses = await serve((app) => {
                app.get("/customers/:id", whenBothIn(() => findCustomer(single, 1)));
                app.post("/orders", whenBothIn(() => listOrders(single)));
            }, [["GET", "/customers/1"], ["POST", "/orders", { total: 5 }]]);
            expect(statuses).to.deep.equal([200, 200]);

            const found = await storedTags("SELECT %FROM \"sqlc_seq_customers\" AS \"Customer\"%");
            expect({ route: found.route, method: found.method }).to.deep.equal({ route: "/customers/:id", method: "GET" });
            expectSite(found, CUSTOMERS, "findCustomer");
            const listed = await storedTags("SELECT %FROM \"sqlc_seq_orders\" AS \"Order\" WHERE%");
            expect({ route: listed.route, method: listed.method }).to.deep.equal({ route: "/orders", method: "POST" });
            expectSite(listed, ORDERS, "listOrders");
        });
    });
});
