"use strict";

const express = require("express");
const { expect } = require("chai");
const { wrapSequelizeAsMiddleware } = require("../index");

// Middleware that runs before the router, such as a session lookup, sends queries while
// req.route is still undefined.
describe("A query in a request before a route matches", () => {
    const fakeSequelize = {
        dialect: {
            Query: { prototype: { run: (sql) => Promise.resolve(sql), sequelize: { options: {} } } },
        },
    };
    const app = express();
    app.use(wrapSequelizeAsMiddleware(fakeSequelize, { db_driver: true, method: true, route: true, file: false, func_name: false }));
    app.use((req, res, next) => {
        try {
            fakeSequelize.dialect.Query.prototype.run("SELECT 1").then((sql) => res.json({ sql }), next);
        } catch (err) {
            next(err);
        }
    });

    it("is sent with the method and no route", async () => {
        const server = app.listen(0);
        try {
            const response = await fetch(`http://127.0.0.1:${server.address().port}/anything`);
            expect(response.status).to.equal(200);
            expect((await response.json()).sql).to.equal(`SELECT 1 /*db_driver='sequelize%3A${require("sequelize").version}',method='GET'*/`);
        } finally {
            server.close();
        }
    });
});
