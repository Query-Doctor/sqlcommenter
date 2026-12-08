"use strict";

const Module = require("node:module");
const { expect } = require("chai");

// This package does not depend on knex, so `knex/package` is not found from it when it is
// installed apart from the app's knex: a `file:` or linked dependency is resolved from its own
// directory.
describe("db_driver when knex's version cannot be found", () => {
    const entry = require.resolve("../index");
    let original;
    let load;
    let wrapMainKnex;

    before(() => {
        original = require.cache[entry];
        load = Module._load;
        Module._load = function (request, ...rest) {
            if (request === "knex/package") {
                const err = new Error(`Cannot find module '${request}'`);
                err.code = "MODULE_NOT_FOUND";
                throw err;
            }
            return load.call(this, request, ...rest);
        };
        delete require.cache[entry];
        ({ wrapMainKnex } = require("../index"));
    });

    after(() => {
        Module._load = load;
        require.cache[entry] = original;
    });

    it("is sent as knex, with no version", async () => {
        const knex = { Client: { prototype: { query: (conn, obj) => Promise.resolve(obj) } } };
        wrapMainKnex(knex, { db_driver: true, file: false, func_name: false });
        const { sql } = await knex.Client.prototype.query(null, { sql: "SELECT 1" });
        expect(sql).to.equal("SELECT 1 /*db_driver='knex'*/");
    });
});
