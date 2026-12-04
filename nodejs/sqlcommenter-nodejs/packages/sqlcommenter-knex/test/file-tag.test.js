"use strict";

const { expect } = require("chai");
const { wrapMainKnex } = require("../index");

const fakeKnex = (include) => {
    const knex = {
        Client: { prototype: { query: (conn, obj) => Promise.resolve(obj) } },
        VERSION: () => "fake:0.0.1",
    };
    wrapMainKnex(knex, include);
    return knex;
};

// The `file` value for a line and column of this file, encoded.
const site = (line, col) => encodeURIComponent(`${__filename}:${line}:${col}`);

describe("The file and func_name tags", () => {
    it("name the app function that sent the statement, by default", async () => {
        const knex = fakeKnex();
        async function listOrders() {
            return knex.Client.prototype.query(null, { sql: "SELECT 1" });
        }
        const { sql } = await listOrders();
        expect(sql).to.equal(`SELECT 1 /*file='${site(22, 42)}',func_name='listOrders'*/`);
    });

    it("are sent when include names other keys only", async () => {
        const knex = fakeKnex({ db_driver: true });
        async function listOrders() {
            return knex.Client.prototype.query(null, { sql: "SELECT 1" });
        }
        const { sql } = await listOrders();
        expect(sql).to.equal(
            `SELECT 1 /*db_driver='knex%3Afake%3A0.0.1',file='${site(31, 42)}',func_name='listOrders'*/`,
        );
    });

    it("leave out func_name for an anonymous function", async () => {
        const knex = fakeKnex();
        const { sql } = await (async () => knex.Client.prototype.query(null, { sql: "SELECT 1" }))();
        expect(sql).to.equal(`SELECT 1 /*file='${site(41, 66)}'*/`);
    });

    it("are left out when include sets them to false", async () => {
        const knex = fakeKnex({ db_driver: true, file: false, func_name: false });
        const { sql } = await knex.Client.prototype.query(null, { sql: "SELECT 1" });
        expect(sql).to.equal("SELECT 1 /*db_driver='knex%3Afake%3A0.0.1'*/");
    });
});
