"use strict";

// End to end: the comment reaches Postgres 17 and Query Doctor reads the call site
// from what pg_stat_statements stored. Set SQLCOMMENTER_PG to
// `user:password@host:port/db` of a Postgres with pg_stat_statements loaded;
// without it these tests are skipped, unless SQLCOMMENTER_REQUIRE_PG is set.
//
// Not tested, since they cannot happen with knex: statement caching mixing call
// sites (knex sends no named prepared statements, and the comment is written into
// the text of every call), lazy-loaded relations (knex has none), and writes
// flushed at commit (knex sends each write when it is awaited).

const path = require("node:path");
const express = require("express");
const { expect } = require("chai");
const Knex = require("knex");
const { wrapMainKnexAsMiddleware } = require("../index");
const pg = require("./pg-stat-statements");
// Imported the way an app imports them: V8 names a function called as `listOrders()`
// `Object.listOrders` when the query is sent before the first await.
const {
    listOrders,
    orderTotalAfterWait,
    placeOrder,
    placeOrderManually,
    placeOrderWithSavepoint,
    orderWriter,
    placeOrderWith,
    countLargeOrders,
    countOrders,
    countOrdersForReport,
} = require("./app/orders");
const { findCustomer, customerExists } = require("./app/customers");

const ORDERS = path.join(__dirname, "app", "orders.js");
const CUSTOMERS = path.join(__dirname, "app", "customers.js");
const DRIVER = `knex:${require("knex/package").version}`;

pg.describeOnPostgres("Knex on Postgres", function () {
    this.timeout(20000);

    let knex;
    // One pooled connection, so every call site in a test shares it.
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
        middleware = wrapMainKnexAsMiddleware(Knex, { db_driver: true, route: true, method: true });
        knex = Knex({ client: "pg", connection: pg.url, pool: { min: 1, max: 2 } });
        single = Knex({ client: "pg", connection: pg.url, pool: { min: 1, max: 1 } });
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
        if (single)
            await single.destroy();
        if (stats)
            await stats.end();
    });

    describe("call sites", () => {
        it("names each of two app functions in two files", async () => {
            await listOrders(knex);
            await findCustomer(knex, 1);

            const listed = await storedTags("%FROM \"sqlc_knex_orders\" where%");
            expectSite(listed, ORDERS, "listOrders");
            expect(listed.db_driver).to.equal(DRIVER);

            const found = await storedTags("%FROM \"sqlc_knex_customers\"%");
            expectSite(found, CUSTOMERS, "findCustomer");
        });

        it("names the app function of a query sent after an await", async () => {
            await orderTotalAfterWait(knex);

            const tags = await storedTags("%sum(\"total\")%");
            expectSite(tags, ORDERS, "orderTotalAfterWait");
        });

        it("tags raw SQL with a bound parameter, the comment holding no placeholder", async () => {
            await countLargeOrders(knex, 1);

            const [text] = await pg.stored(stats, "%count(*) AS n%");
            expect(text).to.match(/WHERE total > \$1 \/\*/);
            const tags = pg.readTags(text);
            expectSite(tags, ORDERS, "countLargeOrders");
        });

        it("sends each call site's own text for the same SQL, and Postgres stores the first", async () => {
            const driver = pg.recordDriver();
            try {
                await findCustomer(knex, 1);
                await customerExists(knex, 1);
            } finally {
                driver.stop();
            }

            const sent = driver.sent.filter(({ text }) => text.includes("from \"sqlc_knex_customers\""));
            expect(sent).to.have.length(2);
            const [first, second] = sent.map(({ text }) => pg.readTags(text));
            expectSite(first, CUSTOMERS, "findCustomer");
            expectSite(second, CUSTOMERS, "customerExists");

            // pg_stat_statements keeps the first text it records for a statement (SPEC.md
            // section 3), so the second call site's tags never reach it.
            const stored = await storedTags("%FROM \"sqlc_knex_customers\"%");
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

            const pids = driver.sent.map(({ pid }) => pid);
            expect(new Set(pids).size, "backend processes").to.equal(1);
            expectSite(await storedTags("%FROM \"sqlc_knex_orders\" where%"), ORDERS, "listOrders");
            expectSite(await storedTags("%FROM \"sqlc_knex_customers\"%"), CUSTOMERS, "findCustomer");
        });
    });

    // The transaction wrap is installed by the dialect's first statement, which `before` sends.
    describe("transactions", () => {
        it("names the line and function of a query in a transaction callback", async () => {
            await placeOrder(knex, 1);

            const tags = await storedTags("insert into \"sqlc_knex_orders\"%");
            // SPEC.md 2.2: a closure is named after the function that holds it.
            expectSite(tags, ORDERS, "placeOrder");

            const begin = await storedTags("BEGIN%");
            expectSite(begin, ORDERS, "placeOrderBegin", { func: "placeOrder" });
        });

        it("names the line and function of a query in a transaction the app commits", async () => {
            await placeOrderManually(knex, 1);

            const tags = await storedTags("insert into \"sqlc_knex_orders\"%");
            expectSite(tags, ORDERS, "placeOrderManually");

            const commit = await storedTags("COMMIT%");
            expectSite(commit, ORDERS, "commitOrder", { func: "placeOrderManually", token: "commit(" });
        });

        it("names the line and function of a query in a savepoint", async () => {
            await placeOrderWithSavepoint(knex, 1);

            const tags = await storedTags("insert into \"sqlc_knex_orders\"%");
            expectSite(tags, ORDERS, "placeOrderWithSavepoint");
        });

        it("sends no func_name for a callback another function passes to the transaction", async () => {
            await placeOrderWith(knex, orderWriter(1));

            const tags = await storedTags("insert into \"sqlc_knex_orders\"%");
            // orderWriter holds the callback but is on no stack by then, and placeOrderWith,
            // which is, does not hold it: no name is better than a wrong one.
            expectSite(tags, ORDERS, "orderWriter", { func: null });
        });

        it("sends no file for the COMMIT knex sends once the callback returns", async () => {
            await placeOrder(knex, 1);

            // No app frame is on the stack when knex commits, and a knex path is not a call site.
            const tags = await storedTags("COMMIT%");
            expect(tags).to.deep.equal({ db_driver: DRIVER });
        });
    });

    describe("placement", () => {
        it("puts the comment before a trailing ';'", async () => {
            await countOrders(knex);

            const [text] = await pg.stored(stats, "%count(*) AS n FROM sqlc_knex_orders%");
            expect(text).to.match(/sqlc_knex_orders \/\*.*\*\/$/);
            expectSite(pg.readTags(text), ORDERS, "countOrders");
        });

        it("sends a statement that already ends in a comment unchanged", async () => {
            await countOrdersForReport(knex);

            const texts = await pg.stored(stats, "%count(*) AS n FROM sqlc_knex_orders%");
            expect(texts).to.deep.equal(["SELECT count(*) AS n FROM sqlc_knex_orders /* report */"]);
        });
    });

    describe("request keys", () => {
        it("adds the route pattern, '?' included, for a query in a request", async () => {
            const statuses = await serve((app) => {
                app.get("/customers/:id?", async (req, res) => {
                    res.json(await findCustomer(knex, Number(req.params.id || 1)));
                });
            }, [["GET", "/customers/1"]]);
            expect(statuses).to.deep.equal([200]);

            const tags = await storedTags("%FROM \"sqlc_knex_customers\"%");
            expect(tags.route).to.equal("/customers/:id?");
            expect(tags.method).to.equal("GET");
            expectSite(tags, CUSTOMERS, "findCustomer");
        });

        it("sends each route's own pattern through one call site, and none outside a request", async () => {
            const driver = pg.recordDriver();
            try {
                await serve((app) => {
                    app.get("/customers/:id", async (req, res) => res.json(await findCustomer(single, 1)));
                    app.post("/orders/:id/customer", async (req, res) => res.json(await findCustomer(single, 1)));
                }, [["GET", "/customers/1"]]);
                await serve((app) => {
                    app.get("/customers/:id", async (req, res) => res.json(await findCustomer(single, 1)));
                    app.post("/orders/:id/customer", async (req, res) => res.json(await findCustomer(single, 1)));
                }, [["POST", "/orders/9/customer", { note: "a body" }]]);
                // The pooled connection was opened in a request; this query is not in one.
                await findCustomer(single, 1);
            } finally {
                driver.stop();
            }

            const sent = driver.sent
                .filter(({ text }) => text.includes("from \"sqlc_knex_customers\""))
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

            const found = await storedTags("%FROM \"sqlc_knex_customers\"%");
            expect({ route: found.route, method: found.method }).to.deep.equal({ route: "/customers/:id", method: "GET" });
            expectSite(found, CUSTOMERS, "findCustomer");
            const listed = await storedTags("%FROM \"sqlc_knex_orders\" where%");
            expect({ route: listed.route, method: listed.method }).to.deep.equal({ route: "/orders", method: "POST" });
            expectSite(listed, ORDERS, "listOrders");
        });
    });
});
