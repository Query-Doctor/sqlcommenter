"use strict";

const { expect } = require("chai");
const { wrapMainKnex } = require("../index");

// With the comment after a trailing `;`, Postgres records the statement without it
// (SPEC.md 1.3), so the comment goes before the `;`.
describe("A statement ending in ';'", () => {
    const fakeKnex = {
        Client: { prototype: { query: (conn, obj) => Promise.resolve(obj) } },
        VERSION: () => "fake:0.0.1",
    };

    before(() => {
        wrapMainKnex(fakeKnex, { file: false, func_name: false, db_driver: true });
    });

    it("gets the comment before the ';'", async () => {
        const got = await fakeKnex.Client.prototype.query(null, { sql: "BEGIN;" });
        expect(got.sql).to.equal("BEGIN /*db_driver='knex%3Afake%3A0.0.1'*/;");
    });

    it("keeps the ';' last when whitespace follows it", async () => {
        const got = await fakeKnex.Client.prototype.query(null, "SELECT 1 ; \n");
        expect(got.sql).to.equal("SELECT 1 /*db_driver='knex%3Afake%3A0.0.1'*/;");
    });

    it("appends to a statement without one, as before", async () => {
        const got = await fakeKnex.Client.prototype.query(null, { sql: "SELECT 1" });
        expect(got.sql).to.equal("SELECT 1 /*db_driver='knex%3Afake%3A0.0.1'*/");
    });
});
