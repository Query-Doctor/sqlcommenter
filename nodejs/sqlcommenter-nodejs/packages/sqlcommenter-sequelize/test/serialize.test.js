"use strict";

const { expect } = require("chai");
const { wrapSequelize } = require("../index");

// SPEC.md 1.1: encodeURIComponent leaves `'` as it is, and an unescaped `'` would
// end the quoted value early, so each `'` is written `\'`.
describe("A tag value holding a quote", () => {
    const fakeSequelize = {
        dialect: {
            Query: {
                prototype: {
                    run: (sql) => Promise.resolve(sql),
                    sequelize: { options: { timezone: "o'brien" } },
                },
            },
        },
    };

    before(() => {
        wrapSequelize(fakeSequelize, { file: false, func_name: false, client_timezone: true });
    });

    it("has the quote escaped", async () => {
        const got = await fakeSequelize.dialect.Query.prototype.run("SELECT 1");
        expect(got).to.equal("SELECT 1 /*client_timezone='o\\'brien'*/");
    });
});
