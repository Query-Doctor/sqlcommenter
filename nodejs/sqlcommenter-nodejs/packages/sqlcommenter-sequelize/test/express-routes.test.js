"use strict";

// The route and method a real Express app gives each query, read from the SQL node-postgres
// sent, on each Express major the package supports.

const { expect } = require("chai");
const { Sequelize } = require("sequelize");
const { wrapSequelizeAsMiddleware } = require("../index");
const pg = require("./pg-stat-statements");

const DRIVER = `sequelize:${require("sequelize").version}`;

const majors = { "Express 4": require("express4"), "Express 5": require("express5") };

pg.describeOnPostgres("Express request keys", function () {
    this.timeout(20000);

    let sequelize;
    let middleware;

    before(() => {
        // The same include as postgres.test.js: instances of one dialect share the Query
        // class the wrap patches.
        sequelize = new Sequelize(pg.url, { logging: false, pool: { min: 1, max: 2 } });
        middleware = wrapSequelizeAsMiddleware(sequelize, { db_driver: true, route: true, method: true });
    });

    after(async () => {
        if (sequelize)
            await sequelize.close();
    });

    // A query whose text names `step`, so its statement can be told apart from the others.
    const step = (name) => sequelize.query(`SELECT '${name}' AS step`);

    // The request keys, and db_driver, of each statement sent for `name`. file and func_name
    // are left out: they name this file, which the call-site tests cover.
    const keysOf = (driver, name) => driver.sent
        .filter(({ text }) => text.startsWith(`SELECT '${name}' AS step`))
        .map(({ text }) => {
            const { file, func_name, ...keys } = pg.readTags(text);
            return keys;
        });

    for (const [major, express] of Object.entries(majors)) {
        describe(major, () => {
            // Serves the app `build` sets up, after the middleware, sends `requests` at once, each
            // `[method, url, body]`, and returns the statuses and every statement the driver
            // received meanwhile.
            async function serve(build, requests) {
                const app = express();
                app.use(middleware);
                build(app);
                const driver = pg.recordDriver();
                const server = app.listen(0);
                try {
                    const base = `http://127.0.0.1:${server.address().port}`;
                    const responses = await Promise.all(requests.map(([method, url, body]) => fetch(base + url, {
                        method,
                        headers: body && { "content-type": "application/json" },
                        body: body && JSON.stringify(body),
                    })));
                    return { statuses: responses.map((response) => response.status), driver };
                } finally {
                    server.close();
                    driver.stop();
                }
            }

            const answer = (name) => async (req, res, next) => {
                try {
                    await step(name);
                    res.json({});
                } catch (err) {
                    next(err);
                }
            };

            it("sends a handler's route pattern and method, and nothing of the path or query string", async () => {
                const { statuses, driver } = await serve((app) => {
                    app.get("/orders/:id", answer("handler"));
                }, [["GET", "/orders/abc123?token=s3cret"]]);
                expect(statuses).to.deep.equal([200]);
                expect(keysOf(driver, "handler")).to.deep.equal([{ db_driver: DRIVER, method: "GET", route: "/orders/:id" }]);
                for (const { text } of driver.sent)
                    expect(text).not.to.match(/abc123|s3cret/);
            });

            it("sends the method and no route before a route matches, and the route from the handler", async () => {
                const { statuses, driver } = await serve((app) => {
                    app.use(async (req, res, next) => {
                        await step("session");
                        next();
                    });
                    app.get("/orders/:id", answer("handler"));
                }, [["GET", "/orders/abc123"]]);
                expect(statuses).to.deep.equal([200]);
                expect(keysOf(driver, "session")).to.deep.equal([{ db_driver: DRIVER, method: "GET" }]);
                expect(keysOf(driver, "handler")).to.deep.equal([{ db_driver: DRIVER, method: "GET", route: "/orders/:id" }]);
            });

            it("sends the method, no route and nothing of the URL, for a request no route matches", async () => {
                const { statuses, driver } = await serve((app) => {
                    app.use(async (req, res, next) => {
                        await step("lookup");
                        next();
                    });
                    app.get("/orders/:id", answer("handler"));
                    app.use(async (req, res) => {
                        await step("not-found");
                        res.status(404).json({});
                    });
                }, [["GET", "/reset-password/abc123?token=s3cret"]]);
                expect(statuses).to.deep.equal([404]);
                expect(keysOf(driver, "lookup")).to.deep.equal([{ db_driver: DRIVER, method: "GET" }]);
                expect(keysOf(driver, "not-found")).to.deep.equal([{ db_driver: DRIVER, method: "GET" }]);
                expect(keysOf(driver, "handler")).to.deep.equal([]);
                for (const { text } of driver.sent)
                    expect(text).not.to.match(/abc123|s3cret|undefined|null/);
            });

            it("sends the full pattern of a route in mounted and nested routers", async () => {
                const { statuses, driver } = await serve((app) => {
                    const items = express.Router();
                    items.get("/items/:id", answer("mounted"));
                    app.use("/api", items);
                    const v1 = express.Router();
                    v1.get("/items/:id", answer("nested"));
                    const api = express.Router();
                    api.use("/v1", v1);
                    app.use("/api", api);
                }, [["GET", "/api/items/abc123"], ["GET", "/api/v1/items/abc123"]]);
                expect(statuses).to.deep.equal([200, 200]);
                expect(keysOf(driver, "mounted")).to.deep.equal([{ db_driver: DRIVER, method: "GET", route: "/api/items/:id" }]);
                expect(keysOf(driver, "nested")).to.deep.equal([{ db_driver: DRIVER, method: "GET", route: "/api/v1/items/:id" }]);
            });

            it("sends the path a parameterised mount matched, since Express keeps no mount pattern", async () => {
                const { statuses, driver } = await serve((app) => {
                    const posts = express.Router();
                    posts.get("/posts/:postId", answer("posts"));
                    app.use("/users/:userId", posts);
                }, [["GET", "/users/5/posts/7"]]);
                expect(statuses).to.deep.equal([200]);
                expect(keysOf(driver, "posts")).to.deep.equal([{ db_driver: DRIVER, method: "GET", route: "/users/5/posts/:postId" }]);
            });

            it("sends the route of a handler that runs after a body parser", async () => {
                const { statuses, driver } = await serve((app) => {
                    app.use(express.json());
                    app.post("/orders", answer("create"));
                }, [["POST", "/orders", { total: 5 }]]);
                expect(statuses).to.deep.equal([200]);
                expect(keysOf(driver, "create")).to.deep.equal([{ db_driver: DRIVER, method: "POST", route: "/orders" }]);
            });

            it("keeps each of two concurrent requests' own route", async () => {
                // The first request in creates a promise that both await; the second resolves it.
                let bothIn;
                let release;
                const whenBothIn = (name) => async (req, res, next) => {
                    if (bothIn)
                        release();
                    else
                        bothIn = new Promise((resolve) => (release = resolve));
                    await bothIn;
                    return answer(name)(req, res, next);
                };
                const { statuses, driver } = await serve((app) => {
                    app.get("/customers/:id", whenBothIn("customer"));
                    app.post("/orders", whenBothIn("order"));
                }, [["GET", "/customers/1"], ["POST", "/orders"]]);
                expect(statuses).to.deep.equal([200, 200]);
                expect(keysOf(driver, "customer")).to.deep.equal([{ db_driver: DRIVER, method: "GET", route: "/customers/:id" }]);
                expect(keysOf(driver, "order")).to.deep.equal([{ db_driver: DRIVER, method: "POST", route: "/orders" }]);
            });
        });
    }
});
