"use strict";

const { expect } = require("chai");
const { wrapSequelize } = require("../index");

const version = require("sequelize").version;
const driver = `db_driver='sequelize%3A${version}'`;

// Sequelize ends the statements it generates with `;`. With the comment after it,
// Postgres records the statement without the comment (SPEC.md 1.3), so the comment
// goes before the `;`.
describe("A statement ending in ';'", () => {
    const fakeSequelize = {
        dialect: {
            Query: {
                prototype: {
                    run: (sql) => Promise.resolve(sql),
                    sequelize: { options: {} },
                },
            },
        },
    };

    before(() => {
        wrapSequelize(fakeSequelize, { file: false, func_name: false, db_driver: true });
    });

    it("gets the comment before the ';'", async () => {
        const got = await fakeSequelize.dialect.Query.prototype.run('SELECT "id" FROM "orders";');
        expect(got).to.equal(`SELECT "id" FROM "orders" /*${driver}*/;`);
    });

    it("keeps the ';' last when whitespace follows it", async () => {
        const got = await fakeSequelize.dialect.Query.prototype.run("SELECT 1 ; \n");
        expect(got).to.equal(`SELECT 1 /*${driver}*/;`);
    });

    it("appends to a statement without one, as before", async () => {
        const got = await fakeSequelize.dialect.Query.prototype.run("SELECT 1");
        expect(got).to.equal(`SELECT 1 /*${driver}*/`);
    });
});
