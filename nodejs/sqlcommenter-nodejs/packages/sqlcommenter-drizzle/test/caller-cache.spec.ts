import { test, beforeEach } from "node:test";
import assert from "node:assert";
import { pgTable, serial, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { patchDrizzle, traceCaller, _resetCallerCache } from "../src/index.js";

beforeEach(() => _resetCallerCache());

// Wraps the installed stack formatter to count how many stacks get formatted.
// Formatting is the expensive step under --enable-source-maps: every frame is mapped.
function countFormats<T>(run: () => T): { result: T; formats: number } {
  const previous = Error.prepareStackTrace!;
  let formats = 0;
  Error.prepareStackTrace = (error, callSites) => {
    formats++;
    return previous(error, callSites);
  };
  try {
    return { result: run(), formats };
  } finally {
    Error.prepareStackTrace = previous;
  }
}

// Calls `call` three times from one spot, so every call has the same raw stack.
function thrice<T>(call: () => T): T[] {
  const results: T[] = [];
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

test("formats the stack once per call site, not once per call", () => {
  const { result, formats } = countFormats(() => thrice(sameSite));
  assert.strictEqual(formats, 1);
  assert.deepStrictEqual(result[1], result[0]);
  assert.deepStrictEqual(result[2], result[0]);
});

test("formats again for a different call site", () => {
  const { formats } = countFormats(() => thrice(() => [sameSite(), otherSite()]));
  assert.strictEqual(formats, 2);
});

test("restores the stack formatter that was installed before", () => {
  const installed = Error.prepareStackTrace;
  sameSite();
  sameSite();
  assert.strictEqual(Error.prepareStackTrace, installed);

  const custom = (e: Error, cs: NodeJS.CallSite[]) => [String(e), ...cs.map((c) => `    at ${c}`)].join("\n");
  Error.prepareStackTrace = custom;
  try {
    sameSite();
    assert.strictEqual(Error.prepareStackTrace, custom);
  } finally {
    Error.prepareStackTrace = installed;
  }
});

// --- A cached caller equals the uncached one -------------------------------
// Each shape is resolved three times from one spot: the first call takes the
// uncached path, the next two come from the cache, and all three must be
// identical, symbol included.

class Repo {
  static load() {
    return traceCaller();
  }
  list() {
    return traceCaller();
  }
}
const shapes: Record<string, () => ReturnType<typeof traceCaller>> = {
  named: function named() {
    return traceCaller();
  },
  arrow: () => traceCaller(),
  method: () => ({ find() { return traceCaller(); } }).find(),
  classMethod: () => new Repo().list(),
  staticMethod: () => Repo.load(),
  anonymous: () => ((): ReturnType<typeof traceCaller> => traceCaller())(),
  constructed: () => {
    let caller: ReturnType<typeof traceCaller>;
    new (class Built {
      constructor() {
        caller = traceCaller();
      }
    })();
    return caller;
  },
};

for (const [shape, call] of Object.entries(shapes)) {
  test(`a cached caller equals the uncached one: ${shape}`, () => {
    const { result, formats } = countFormats(() => thrice(call));
    assert.ok(result[0]?.file, "the uncached path resolves a caller");
    assert.strictEqual(formats, 1, "later calls are served from the cache");
    assert.deepStrictEqual(result[1], result[0]);
    assert.deepStrictEqual(result[2], result[0]);
  });
}

test("a cached caller equals the uncached one: async frame", async () => {
  async function loadAsync() {
    await null;
    return traceCaller();
  }
  const results = [];
  for (let i = 0; i < 3; i++) {
    results.push(await loadAsync());
  }
  assert.strictEqual(results[0]?.symbol, "loadAsync");
  assert.deepStrictEqual(results[1], results[0]);
  assert.deepStrictEqual(results[2], results[0]);
});

// One helper reached from two different paths: the selected frame is the helper
// in both, but the stacks differ. Each path's cached caller must equal what it
// resolves to on its own with an empty cache, so no path borrows another's entry.
test("two paths into one helper each keep their own uncached result", () => {
  function helper() {
    return traceCaller();
  }
  function pathA() {
    return helper();
  }
  function pathB() {
    return helper();
  }
  const run = (path: () => ReturnType<typeof traceCaller>) => path();
  const aAlone = run(pathA);
  _resetCallerCache();
  const bAlone = run(pathB);
  _resetCallerCache();

  const { result, formats } = countFormats(() => thrice(() => [run(pathA), run(pathB)]));
  assert.strictEqual(formats, 2, "each path is its own cache entry");
  for (const [a, b] of result) {
    assert.deepStrictEqual(a, aAlone);
    assert.deepStrictEqual(b, bAlone);
  }
});

// --- End to end: repeated queries from one site ----------------------------

const items = pgTable("items", { id: serial("id").primaryKey(), name: text("name") });

test("repeated queries from one site emit byte-identical comments and format once", async () => {
  const logged: string[] = [];
  const db = patchDrizzle(
    drizzle({ schema: { items }, logger: { logQuery: (query) => logged.push(query) } }),
  );
  await db.$client.exec("CREATE TABLE items (id serial primary key, name text);");

  function listItems() {
    return db.select().from(items);
  }
  // Built synchronously from one spot, so every query has the same raw stack.
  const { result: built, formats } = countFormats(() => thrice(listItems));
  await Promise.all(built);

  assert.strictEqual(formats, 1);
  assert.strictEqual(logged.length, 3);
  assert.strictEqual(logged[1], logged[0]);
  assert.strictEqual(logged[2], logged[0]);
  assert.match(logged[0], /func_name='listItems'/);
});
