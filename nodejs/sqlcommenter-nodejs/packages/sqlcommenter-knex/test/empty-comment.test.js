"use strict";

const { expect } = require("chai");
const { wrapMainKnex } = require("../index");

// SPEC.md 1.2: a writer with no pairs to send must not append an empty comment.
describe("A statement with no tag to send", () => {
    const fakeKnex = {
        Client: { prototype: { query: (conn, obj) => Promise.resolve(obj) } },
        VERSION: () => "fake:0.0.1",
    };

    before(() => {
        // route is the only key included, and no request is in scope.
        wrapMainKnex(fakeKnex, { file: false, func_name: false, route: true });
    });

    it("is sent unchanged", async () => {
        const got = await fakeKnex.Client.prototype.query(null, { sql: "SELECT 1" });
        expect(got.sql).to.equal("SELECT 1");
    });
});
