"use strict";

const { expect } = require("chai");
const { wrapMainKnex } = require("../index");

// SPEC.md 1.1: encodeURIComponent leaves `'` as it is, and an unescaped `'` would
// end the quoted value early, so each `'` is written `\'`.
describe("A tag value holding a quote", () => {
    const fakeKnex = {
        Client: { prototype: { query: (conn, obj) => Promise.resolve(obj) } },
        VERSION: () => "o'brien",
    };

    before(() => {
        wrapMainKnex(fakeKnex, { file: false, func_name: false, db_driver: true });
    });

    it("has the quote escaped", async () => {
        const got = await fakeKnex.Client.prototype.query(null, { sql: "SELECT 1" });
        expect(got.sql).to.equal("SELECT 1 /*db_driver='knex%3Ao\\'brien'*/");
    });
});
