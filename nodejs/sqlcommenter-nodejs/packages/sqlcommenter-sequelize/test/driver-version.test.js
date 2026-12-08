"use strict";

const Module = require("node:module");
const { expect } = require("chai");

// This package does not depend on sequelize, so `sequelize` is not found from it when it is
// installed apart from the app's sequelize: a `file:` or linked dependency is resolved from its
// own directory.
describe("The package when it cannot find sequelize itself", () => {
    const entry = require.resolve("../index");
    let original;
    let load;
    let loaded;

    before(() => {
        original = require.cache[entry];
        load = Module._load;
        Module._load = function (request, ...rest) {
            if (request === "sequelize" || request.startsWith("sequelize/")) {
                const err = new Error(`Cannot find module '${request}'`);
                err.code = "MODULE_NOT_FOUND";
                throw err;
            }
            return load.call(this, request, ...rest);
        };
        delete require.cache[entry];
        try {
            loaded = require("../index");
        } catch (err) {
            loaded = err;
        }
    });

    after(() => {
        Module._load = load;
        require.cache[entry] = original;
    });

    const fakeQuery = () => ({ prototype: { run: (sql) => Promise.resolve(sql), sequelize: { options: {} } } });

    it("loads", () => {
        expect(loaded).not.to.be.an("error");
    });

    it("sends the version of the Sequelize the instance was made with", async () => {
        class Sequelize {
            static version = "6.0.0-app";
            dialect = { Query: fakeQuery() };
        }
        const sequelize = new Sequelize();
        loaded.wrapSequelize(sequelize, { db_driver: true, file: false, func_name: false });
        expect(await sequelize.dialect.Query.prototype.run("SELECT 1"))
            .to.equal("SELECT 1 /*db_driver='sequelize%3A6.0.0-app'*/");
    });

    it("sends db_driver as sequelize, with no version, when the instance has none", async () => {
        const sequelize = { dialect: { Query: fakeQuery() } };
        loaded.wrapSequelize(sequelize, { db_driver: true, file: false, func_name: false });
        expect(await sequelize.dialect.Query.prototype.run("SELECT 1")).to.equal("SELECT 1 /*db_driver='sequelize'*/");
    });
});
