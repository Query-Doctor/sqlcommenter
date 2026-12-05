"use strict";

const express = require("express");
const { expect } = require("chai");
const { wrapMainKnexAsMiddleware } = require("../index");

const fakeKnex = () => ({
    Client: { prototype: { query: (conn, obj) => Promise.resolve(obj) } },
    VERSION: () => "fake:0.0.1",
});

const serve = async (app, method, path) => {
    const server = app.listen(0);
    try {
        const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method });
        expect(response.status).to.equal(200);
        return (await response.json()).sql;
    } finally {
        server.close();
    }
};

describe("method", () => {
    const knex = fakeKnex();
    const app = express();
    app.use(wrapMainKnexAsMiddleware(knex, { db_driver: true, method: true, route: true, file: false, func_name: false }));
    const handler = (req, res, next) => {
        knex.Client.prototype.query(null, { sql: "SELECT 1" }).then(({ sql }) => res.json({ sql }), next);
    };
    app.get("/orders/:id", handler);
    app.post("/orders", handler);

    it("is sent with the route of a GET request", async () => {
        expect(await serve(app, "GET", "/orders/42")).to.equal(
            "SELECT 1 /*db_driver='knex%3Afake%3A0.0.1',method='GET',route='%2Forders%2F%3Aid'*/");
    });

    it("is sent with the route of a POST request", async () => {
        expect(await serve(app, "POST", "/orders")).to.equal(
            "SELECT 1 /*db_driver='knex%3Afake%3A0.0.1',method='POST',route='%2Forders'*/");
    });

    it("is not sent, nor is route, outside a request", async () => {
        // The middleware has served requests above, so this is the case it must leave untagged.
        await serve(app, "GET", "/orders/42");
        const { sql } = await knex.Client.prototype.query(null, { sql: "SELECT 1" });
        expect(sql).to.equal("SELECT 1 /*db_driver='knex%3Afake%3A0.0.1'*/");
    });

    it("is sent with no include map", async () => {
        const defaultKnex = fakeKnex();
        const defaultApp = express();
        defaultApp.use(wrapMainKnexAsMiddleware(defaultKnex));
        defaultApp.get("/orders/:id", (req, res, next) => {
            defaultKnex.Client.prototype.query(null, { sql: "SELECT 1" }).then(({ sql }) => res.json({ sql }), next);
        });
        expect(await serve(defaultApp, "GET", "/orders/42")).to.match(/method='GET',route='%2Forders%2F%3Aid'\*\/$/);
    });
});
