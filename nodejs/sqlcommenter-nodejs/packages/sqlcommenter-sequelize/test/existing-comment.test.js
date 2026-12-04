"use strict";

const { expect } = require("chai");
const { wrapSequelize } = require("../index");

const comment = `/*db_driver='sequelize%3A${require("sequelize").version}'*/`;

// SPEC.md 1.3: only a comment at the end of the statement leaves it unchanged,
// since a reader takes the last comment and a second one would hide the first.
describe("A statement that already holds a comment", () => {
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
    const run = (sql) => fakeSequelize.dialect.Query.prototype.run(sql);

    before(() => {
        wrapSequelize(fakeSequelize, { file: false, func_name: false, db_driver: true });
    });

    it("is tagged when the comment leads, such as an optimizer hint", async () => {
        const sql = "/*+ SeqScan(people) */ SELECT * FROM people";
        expect(await run(sql)).to.equal(`${sql} ${comment}`);
    });

    it("is tagged when '--' sits in a string literal", async () => {
        const sql = "SELECT * FROM people WHERE name = '--'";
        expect(await run(sql)).to.equal(`${sql} ${comment}`);
    });

    it("is left unchanged when it ends in a comment", async () => {
        const sql = "SELECT * FROM people /* existing */";
        expect(await run(sql)).to.equal(sql);
    });

    it("is left unchanged when it ends in a comment and ';'", async () => {
        const sql = "SELECT * FROM people /* existing */ ;";
        expect(await run(sql)).to.equal(sql);
    });
});
