"use strict";

// Ported from the typeorm package's caller-selection, caller-cache and path tests.

const { expect } = require("chai");
const { callerFromStack, traceCaller, _resetCallerCache } = require("../caller");
const { name: PACKAGE } = require("../package.json");

// Stacks as `new Error().stack` prints them inside traceCaller. A query that
// resumes from Node's microtask queue has a Node frame below the ORM's.
const header = [
    "Error",
    `    at traceCaller (/app/node_modules/${PACKAGE}/caller.js:110:31)`,
    `    at Client.query (/app/node_modules/${PACKAGE}/index.js:71:24)`,
    "    at Runner.query (/app/node_modules/knex/lib/execution/runner.js:147:36)",
];

describe("Caller selection", () => {
    it("skips Node's own frames and selects the app's frame", () => {
        const stack = [
            ...header,
            "    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)",
            "    at async Runner.run (/app/node_modules/knex/lib/execution/runner.js:30:19)",
            "    at async OrderService.list (/app/lib/orders.js:22:21)",
        ].join("\n");
        const caller = callerFromStack(stack);
        expect(caller).to.deep.equal({ file: "/app/lib/orders.js:22:21", symbol: "OrderService.list" });
    });

    it("skips a frame with no file location, such as Promise.all", () => {
        const stack = [
            ...header,
            "    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)",
            "    at async Promise.all (index 0)",
            "    at async loadDashboard (/app/lib/dashboard.js:20:43)",
        ].join("\n");
        expect(callerFromStack(stack)).to.deep.equal({ file: "/app/lib/dashboard.js:20:43", symbol: "loadDashboard" });
    });

    it("sends no symbol for an anonymous function", () => {
        const stack = [...header, "    at async /app/lib/transfer.js:9:7"].join("\n");
        expect(callerFromStack(stack)).to.deep.equal({ file: "/app/lib/transfer.js:9:7", symbol: undefined });
    });

    it("returns no caller, not a Node frame, when the app's frame is out of view", () => {
        const stack = [
            ...header,
            "    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)",
            "    at async Runner.run (/app/node_modules/knex/lib/execution/runner.js:30:19)",
        ].join("\n");
        expect(callerFromStack(stack)).to.equal(undefined);
    });
});

describe("Closure naming", () => {
    beforeEach(() => _resetCallerCache());

    function listAll() {
        return [1].map(() => traceCaller())[0];
    }

    function makeReader() {
        return () => traceCaller();
    }

    function runReader(read) {
        return read();
    }

    it("names a closure after the function whose call it is written into", () => {
        expect(listAll().symbol).to.equal("listAll");
    });

    it("sends no name for a closure run by a function that does not hold it", () => {
        const read = makeReader();
        expect(runReader(read).symbol).to.equal(undefined);
    });
});

describe("Stack depth", () => {
    let limit;
    beforeEach(() => {
        _resetCallerCache();
        limit = Error.stackTraceLimit;
    });
    afterEach(() => {
        Error.stackTraceLimit = limit;
    });

    // Calls `inner` from below `depth` frames that V8 places in an installed ORM, the way the
    // ORM's frames sit between the app and the query.
    const below = new Function(
        "depth",
        "inner",
        "function below(depth, inner) { return depth === 0 ? inner() : below(depth - 1, inner); }\n" +
            "return below(depth, inner);\n" +
            "//# sourceURL=/app/node_modules/orm/deep.js",
    );

    function appCall() {
        return below(15, traceCaller);
    }

    it("finds the app's frame below more frames than Node's default limit of 10", () => {
        Error.stackTraceLimit = 10;
        const caller = appCall();
        expect(caller && caller.symbol).to.equal("appCall");
    });

    it("restores the app's stack trace limit", () => {
        Error.stackTraceLimit = 7;
        appCall();
        expect(Error.stackTraceLimit).to.equal(7);
    });
});

describe("Caller cache", () => {
    beforeEach(() => _resetCallerCache());

    // Wraps the installed stack formatter to count how many stacks get formatted.
    function countFormats(run) {
        const previous = Error.prepareStackTrace;
        let formats = 0;
        Error.prepareStackTrace = (error, callSites) => {
            formats++;
            return previous ? previous(error, callSites) : [String(error), ...callSites.map((c) => `    at ${c}`)].join("\n");
        };
        try {
            return { result: run(), formats };
        } finally {
            Error.prepareStackTrace = previous;
        }
    }

    function thrice(call) {
        const results = [];
        for (let i = 0; i < 3; i++) {
            results.push(call());
        }
        return results;
    }

    function sameSite() {
        return traceCaller();
    }
    function otherSite() {
        return traceCaller();
    }

    it("formats the stack once per call site, not once per call", () => {
        const { result, formats } = countFormats(() => thrice(sameSite));
        expect(formats).to.equal(1);
        expect(result[1]).to.deep.equal(result[0]);
        expect(result[2]).to.deep.equal(result[0]);
    });

    it("formats again for a different call site", () => {
        const { formats } = countFormats(() => thrice(() => [sameSite(), otherSite()]));
        expect(formats).to.equal(2);
    });

    it("restores the stack formatter that was installed before", () => {
        const installed = Error.prepareStackTrace;
        sameSite();
        expect(Error.prepareStackTrace).to.equal(installed);
    });

    it("serves the same caller from the cache as without it, for an async frame", async () => {
        async function loadAsync() {
            await null;
            return traceCaller();
        }
        const results = [];
        for (let i = 0; i < 3; i++) {
            results.push(await loadAsync());
        }
        expect(results[0].symbol).to.equal("loadAsync");
        expect(results[1]).to.deep.equal(results[0]);
        expect(results[2]).to.deep.equal(results[0]);
    });
});
