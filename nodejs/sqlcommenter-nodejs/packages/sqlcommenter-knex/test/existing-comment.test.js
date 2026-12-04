"use strict";

const { expect } = require("chai");
const { wrapMainKnex } = require("../index");

const comment = "/*db_driver='knex%3Afake%3A0.0.1'*/";

// SPEC.md 1.3: only a comment at the end of the statement leaves it unchanged,
// since a reader takes the last comment and a second one would hide the first.
describe("A statement that already holds a comment", () => {
    const fakeKnex = {
        Client: { prototype: { query: (conn, obj) => Promise.resolve(obj) } },
        VERSION: () => "fake:0.0.1",
    };
    const query = (sql) => fakeKnex.Client.prototype.query(null, { sql }).then((obj) => obj.sql);

    before(() => {
        wrapMainKnex(fakeKnex, { file: false, func_name: false, db_driver: true });
    });

    it("is tagged when the comment leads, such as an optimizer hint", async () => {
        const sql = "/*+ SeqScan(people) */ SELECT * FROM people";
        expect(await query(sql)).to.equal(`${sql} ${comment}`);
    });

    it("is tagged when '--' sits in a string literal", async () => {
        const sql = "SELECT * FROM people WHERE name = '--'";
        expect(await query(sql)).to.equal(`${sql} ${comment}`);
    });

    it("is left unchanged when it ends in a comment", async () => {
        const sql = "SELECT * FROM people /* existing */";
        expect(await query(sql)).to.equal(sql);
    });

    it("is left unchanged when it ends in a comment and ';'", async () => {
        const sql = "SELECT * FROM people /* existing */ ;";
        expect(await query(sql)).to.equal(sql);
    });
});
