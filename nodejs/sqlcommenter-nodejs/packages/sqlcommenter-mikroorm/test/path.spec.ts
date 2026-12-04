import { test } from "node:test";
import assert from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  findProjectRoot,
  resolveFilePath,
  applyWslPrefix,
  _resetProjectRootCache,
} from "../src/path.js";

test("findProjectRoot", async (t) => {
  t.afterEach(() => {
    _resetProjectRootCache();
  });

  await t.test("returns a directory containing tsconfig.json", () => {
    const root = findProjectRoot();
    assert.ok(
      existsSync(join(root, "tsconfig.json")),
      `Expected ${root} to contain tsconfig.json`,
    );
  });

  await t.test("caches the result across calls", () => {
    const first = findProjectRoot();
    const second = findProjectRoot();
    assert.strictEqual(first, second);
  });
});

test("resolveFilePath", async (t) => {
  t.afterEach(() => {
    _resetProjectRootCache();
  });

  await t.test("resolves path with src/ to project root", () => {
    const projectRoot = findProjectRoot();
    const result = resolveFilePath(
      "/wrong/deploy/dir/src/routes/admin.ts:12:15",
    );
    assert.strictEqual(result, `${projectRoot}/src/routes/admin.ts:12:15`);
  });

  await t.test("leaves path without src/ unchanged", () => {
    const result = resolveFilePath("/some/other/path/routes/admin.ts:5:10");
    assert.strictEqual(result, "/some/other/path/routes/admin.ts:5:10");
  });

  await t.test("preserves line:column suffix", () => {
    const projectRoot = findProjectRoot();
    const result = resolveFilePath("/bad/path/src/index.ts:99:3");
    assert.strictEqual(result, `${projectRoot}/src/index.ts:99:3`);
  });

  await t.test("uses first src/ occurrence", () => {
    const projectRoot = findProjectRoot();
    const result = resolveFilePath(
      "/deploy/src/nested/src/routes/admin.ts:1:1",
    );
    assert.strictEqual(
      result,
      `${projectRoot}/src/nested/src/routes/admin.ts:1:1`,
    );
  });

  await t.test("returns raw string if no line:column suffix", () => {
    const result = resolveFilePath("/some/path/src/file.ts");
    assert.strictEqual(result, "/some/path/src/file.ts");
  });
});

test("applyWslPrefix", async (t) => {
  const originalWslDistroName = process.env.WSL_DISTRO_NAME;

  t.afterEach(() => {
    if (originalWslDistroName === undefined) {
      delete process.env.WSL_DISTRO_NAME;
    } else {
      process.env.WSL_DISTRO_NAME = originalWslDistroName;
    }
  });

  await t.test("prefixes path when WSL_DISTRO_NAME is set", () => {
    process.env.WSL_DISTRO_NAME = "Ubuntu-22.04";
    const path = "/home/user/project/src/file.ts:1:1";
    const result = applyWslPrefix(path);
    assert.strictEqual(result, "//wsl.localhost/Ubuntu-22.04/home/user/project/src/file.ts:1:1");
  });

  await t.test("returns path unchanged when WSL_DISTRO_NAME is not set", () => {
    delete process.env.WSL_DISTRO_NAME;
    const path = "/home/user/project/src/file.ts:1:1";
    const result = applyWslPrefix(path);
    assert.strictEqual(result, path);
  });
});

test("resolveFilePath with WSL", async (t) => {
  const originalWslDistroName = process.env.WSL_DISTRO_NAME;

  t.afterEach(() => {
    _resetProjectRootCache();
    if (originalWslDistroName === undefined) {
      delete process.env.WSL_DISTRO_NAME;
    } else {
      process.env.WSL_DISTRO_NAME = originalWslDistroName;
    }
  });

  await t.test("applies WSL prefix to resolved src/ paths", () => {
    process.env.WSL_DISTRO_NAME = "Ubuntu-22.04";
    const projectRoot = findProjectRoot();
    const rawPath = "/wrong/deploy/dir/src/routes/admin.ts:12:15";
    const result = resolveFilePath(rawPath);
    assert.strictEqual(result, `//wsl.localhost/Ubuntu-22.04${projectRoot}/src/routes/admin.ts:12:15`);
  });
});

test("resolveFilePath for a project inside a directory named src", async (t) => {
  // `<tmp>/home/me/src/shop`, a checkout under ~/src. The real path, since V8 reports
  // real paths and macOS's /tmp is a link to /private/tmp.
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "sqlcommenter-")));
  const shop = join(tmp, "home", "me", "src", "shop");
  mkdirSync(join(shop, "src"), { recursive: true });
  mkdirSync(join(shop, "lib"));
  writeFileSync(join(shop, "tsconfig.json"), "{}");
  writeFileSync(join(shop, "src", "db.ts"), "");
  writeFileSync(join(shop, "lib", "db.ts"), "");
  const cwd = process.cwd();
  t.after(() => {
    process.chdir(cwd);
    _resetProjectRootCache();
    rmSync(tmp, { recursive: true, force: true });
  });

  // Resolves `raw` in a process started in `dir`.
  const resolveFrom = (dir: string, raw: string) => {
    process.chdir(dir);
    _resetProjectRootCache();
    return resolveFilePath(raw);
  };

  for (const [where, dir] of [["the project", shop], ["the filesystem root", "/"], ["a directory above the project", tmp]]) {
    await t.test(`keeps the path of a file that exists, started from ${where}`, () => {
      assert.strictEqual(resolveFrom(dir, `${shop}/src/db.ts:3:7`), `${shop}/src/db.ts:3:7`);
      assert.strictEqual(resolveFrom(dir, `${shop}/lib/db.ts:3:7`), `${shop}/lib/db.ts:3:7`);
    });
  }

  await t.test("rebuilds a relocated path inside the project from the src/ below the root", () => {
    const relocated = `${shop}/.amplify-hosting/compute/src/routes/admin.ts:12:15`;
    assert.strictEqual(resolveFrom(shop, relocated), `${shop}/src/routes/admin.ts:12:15`);
  });
});
