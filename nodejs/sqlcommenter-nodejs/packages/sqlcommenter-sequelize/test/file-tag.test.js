"use strict";

const { expect } = require("chai");
const { wrapSequelize } = require("../index");

const driver = `db_driver='sequelize%3A${require("sequelize").version}'`;

const fakeSequelize = (include) => {
    const sequelize = {
        dialect: {
            Query: { prototype: { run: (sql) => Promise.resolve(sql), sequelize: { options: {} } } },
        },
    };
    wrapSequelize(sequelize, include);
    return sequelize.dialect.Query.prototype;
};

// The `file` value for a line and column of this file, encoded.
const site = (line, col) => encodeURIComponent(`${__filename}:${line}:${col}`);

describe("The file and func_name tags", () => {
    it("name the app function that sent the statement, by default", async () => {
        const query = fakeSequelize();
        async function listOrders() {
            return query.run("SELECT 1;");
        }
        expect(await listOrders()).to.equal(`SELECT 1 /*file='${site(25, 26)}',func_name='listOrders'*/;`);
    });

    it("are sent when include names other keys only", async () => {
        const query = fakeSequelize({ db_driver: true });
        async function listOrders() {
            return query.run("SELECT 1");
        }
        expect(await listOrders()).to.equal(`SELECT 1 /*${driver},file='${site(33, 26)}',func_name='listOrders'*/`);
    });

    it("leave out func_name for an anonymous function", async () => {
        const query = fakeSequelize();
        const sql = await (async () => query.run("SELECT 1"))();
        expect(sql).to.equal(`SELECT 1 /*file='${site(40, 46)}'*/`);
    });

    it("are left out when include sets them to false", async () => {
        const query = fakeSequelize({ db_driver: true, file: false, func_name: false });
        expect(await query.run("SELECT 1")).to.equal(`SELECT 1 /*${driver}*/`);
    });
});
