"use strict";

// Ported from the typeorm package's path tests; path.js is a copy of its src/path.ts.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { expect } = require("chai");
const { findProjectRoot, resolveFilePath, applyWslPrefix, _resetProjectRootCache } = require("../path");

describe("resolveFilePath", () => {
    const originalWslDistro = process.env.WSL_DISTRO_NAME;

    beforeEach(() => {
        delete process.env.WSL_DISTRO_NAME;
    });
    afterEach(() => {
        _resetProjectRootCache();
        if (originalWslDistro === undefined) {
            delete process.env.WSL_DISTRO_NAME;
        } else {
            process.env.WSL_DISTRO_NAME = originalWslDistro;
        }
    });

    it("resolves a path with src/ against the project root", () => {
        const result = resolveFilePath("/wrong/deploy/dir/src/routes/admin.ts:12:15");
        expect(result).to.equal(`${findProjectRoot()}/src/routes/admin.ts:12:15`);
    });

    it("uses the first src/", () => {
        const result = resolveFilePath("/deploy/src/nested/src/routes/admin.ts:1:1");
        expect(result).to.equal(`${findProjectRoot()}/src/nested/src/routes/admin.ts:1:1`);
    });

    it("leaves a path without src/ unchanged", () => {
        expect(resolveFilePath("/some/other/path/routes/admin.js:5:10")).to.equal("/some/other/path/routes/admin.js:5:10");
    });

    it("leaves a path without line and column unchanged", () => {
        expect(resolveFilePath("/some/path/src/file.js")).to.equal("/some/path/src/file.js");
    });

    it("prefixes a resolved path with the WSL share inside WSL", () => {
        process.env.WSL_DISTRO_NAME = "Ubuntu";
        const result = resolveFilePath("/wrong/path/src/routes/admin.ts:12:15");
        expect(result).to.equal(`//wsl.localhost/Ubuntu${findProjectRoot()}/src/routes/admin.ts:12:15`);
    });

    it("leaves a path alone outside WSL", () => {
        expect(applyWslPrefix("/home/user/project/src/index.js")).to.equal("/home/user/project/src/index.js");
    });

    describe("for a project inside a directory named src", () => {
        // `<tmp>/home/me/src/shop`, a checkout under ~/src. The real path, since V8 reports
        // real paths and macOS's /tmp is a link to /private/tmp.
        let tmp;
        let shop;
        let cwd;

        // Resolves `raw` in a process started in `dir`.
        function resolveFrom(dir, raw) {
            process.chdir(dir);
            _resetProjectRootCache();
            return resolveFilePath(raw);
        }

        before(() => {
            tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sqlcommenter-")));
            shop = path.join(tmp, "home", "me", "src", "shop");
            fs.mkdirSync(path.join(shop, "src"), { recursive: true });
            fs.mkdirSync(path.join(shop, "lib"));
            fs.writeFileSync(path.join(shop, "tsconfig.json"), "{}");
            fs.writeFileSync(path.join(shop, "src", "db.ts"), "");
            fs.writeFileSync(path.join(shop, "lib", "db.js"), "");
            cwd = process.cwd();
        });

        after(() => {
            process.chdir(cwd);
            fs.rmSync(tmp, { recursive: true, force: true });
        });

        for (const [where, dir] of [["the project", () => shop], ["the filesystem root", () => "/"], ["a directory above the project", () => tmp]]) {
            it(`keeps the path of a file that exists, started from ${where}`, () => {
                expect(resolveFrom(dir(), `${shop}/src/db.ts:3:7`)).to.equal(`${shop}/src/db.ts:3:7`);
                expect(resolveFrom(dir(), `${shop}/lib/db.js:3:7`)).to.equal(`${shop}/lib/db.js:3:7`);
            });
        }

        it("rebuilds a relocated path inside the project from the src/ below the root", () => {
            const relocated = `${shop}/.amplify-hosting/compute/src/routes/admin.ts:12:15`;
            expect(resolveFrom(shop, relocated)).to.equal(`${shop}/src/routes/admin.ts:12:15`);
        });
    });
});
