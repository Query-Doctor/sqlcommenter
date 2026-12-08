import { AsyncLocalStorage } from "node:async_hooks";
import { alreadyHasTrailingComment, appendComment, serializeTags, type Tag } from "./sqlcommenter.js";
import { als } from "./als.js";
import { pushW3CTraceContext } from "./tracing.js";
import { resolveFilePath } from "./path.js";

const LIBRARY_NAME = "sqlcommenter-mikroorm";

type ConfigLike = {
  get(key: "onQuery"): (sql: string, params: readonly unknown[]) => string;
  set(key: "onQuery", value: (sql: string, params: readonly unknown[]) => string): void;
  getDriver?(): unknown;
};

type DriverLike = {
  execute(...args: unknown[]): unknown;
};

type MikroORMLike = {
  config: ConfigLike;
};

function isValidCaller(line: string): boolean {
  if (line.includes("node_modules")) {
    return false;
  }
  // A query that waited on I/O resumes from Node's microtask queue, so a Node frame
  // (`node:internal/process/task_queues`) can sit below the ORM's frames, and an awaited
  // `Promise.all` adds a frame with no location at all. Neither is the app's code.
  const location = line.match(filepathRegex)?.[1];
  if (!location || location.startsWith("node:")) {
    return false;
  }
  if (line.includes(`${LIBRARY_NAME}/test/`)) {
    return true;
  }
  if (line.includes(LIBRARY_NAME)) {
    return false;
  }
  return true;
}

// (file.ts:12:12) or file.ts:12:12
const filepathRegex = /([^ (]*?:\d+:\d+)\)?$/;

/** The provenance captured from a single V8 stack frame. */
export type CallerInfo = {
  // The source location, `path:line:col`, resolved to the real project root.
  file: string;
  // The enclosing function/method symbol as V8 reports it (e.g. `UserService.list`). Absent for
  // anonymous/top-level frames. Unlike `file`, it's edit-stable — a method name doesn't drift
  // when lines above the call site change.
  symbol?: string;
};

/**
 * Pulls the enclosing function/method symbol out of a V8 stack frame. Named frames look like
 * `    at <symbol> (<location>)`; anonymous/top-level frames are `    at <location>` with no
 * symbol to capture, so we return nothing and the caller falls back to `file` alone.
 */
function extractSymbol(frame: string): string | undefined {
  const match = frame.match(/^\s*at (.+) \(/);
  if (!match) {
    return;
  }
  // V8 prefixes async frames with `async ` in some versions; the symbol is what follows.
  const symbol = match[1].replace(/^async /, "");
  // Anonymous functions — including arrow-assigned methods that surface as
  // `Object.<anonymous>` in bundled/minified builds — carry no stable name.
  if (!symbol || symbol.includes("<anonymous>")) {
    return;
  }
  return symbol;
}

// Node keeps 10 frames by default. For a lazy `Collection.load()` on Postgres the app's frame
// is the 15th on the stack `traceCaller` reads (measured on MikroORM 6.6), so it was cut off;
// 32 leaves room for hooks and nested ORM calls. An app that set a higher limit keeps its own.
const STACK_TRACE_LIMIT = 32;

// Formatting a stack is the expensive step: under `--enable-source-maps`, Node maps every frame
// through its source map. The raw call sites V8 captures are unmapped and cheap to read, and one
// raw stack always formats to the same text, so the caller is resolved once per distinct raw
// stack and served from this cache after that.
const CALLER_CACHE_MAX = 5000;
const callerCache = new Map<string, CallerInfo | undefined>();
const returnCallSites = (_error: Error, callSites: NodeJS.CallSite[]) => callSites;

/**
 * Keys the cache by every raw frame above `traceCaller`. That covers every frame the formatted
 * stack in `traceCaller` holds (it spends one slot on `traceCaller` itself), so two calls with the
 * same key always select the same frame and format it identically. Stopping at the first frame
 * outside `node_modules` would not be safe: in a bundled app that frame can be this library's own
 * code, shared by every caller.
 */
function rawStackKey(): string | undefined {
  const previous = Error.prepareStackTrace;
  Error.prepareStackTrace = returnCallSites;
  try {
    const holder: { stack?: unknown } = {};
    Error.captureStackTrace(holder, traceCaller);
    // `stack` is formatted lazily, on first read, so it has to be read before the formatter is restored.
    const callSites = holder.stack;
    if (!Array.isArray(callSites)) {
      return;
    }
    return callSites.map(String).join("\n");
  } finally {
    Error.prepareStackTrace = previous;
  }
}

export function traceCaller(): CallerInfo | undefined {
  const previousLimit = Error.stackTraceLimit;
  if (!(previousLimit >= STACK_TRACE_LIMIT)) {
    Error.stackTraceLimit = STACK_TRACE_LIMIT;
  }
  try {
    const key = rawStackKey();
    if (key !== undefined && callerCache.has(key)) {
      return callerCache.get(key);
    }
    const caller = callerFromStack(new Error().stack);
    if (key !== undefined) {
      if (callerCache.size >= CALLER_CACHE_MAX) {
        callerCache.clear();
      }
      callerCache.set(key, caller);
    }
    return caller;
  } finally {
    Error.stackTraceLimit = previousLimit;
  }
}

/** @internal Exposed for testing only */
export function _resetCallerCache() {
  callerCache.clear();
}

/**
 * @internal Exported for testing only.
 * `stack` is an Error built in `traceCaller`, so its second line is `traceCaller`'s own frame.
 */
export function callerFromStack(stack: string | undefined): CallerInfo | undefined {
  if (!stack) {
    return;
  }
  // skip 1 line for `Error:`, 1 line for the caller of the current function
  const stackLines = stack.split("\n").slice(2);
  const methodCaller = stackLines.find(isValidCaller);
  if (!methodCaller) {
    return;
  }
  const match = methodCaller.match(filepathRegex);
  if (match) {
    return { file: resolveFilePath(match[1]), symbol: extractSymbol(methodCaller) };
  }
}

const WellKnownFields = {
  dbDriver: "db_driver",
  file: "file",
  funcName: "func_name",
  route: "route",
} as const;

// The app's call site, read where a statement enters the driver's `execute`. The driver hands
// the statement on through `.catch()` and promises returned without `await`, which V8's async
// stack does not follow, so by the time `onQuery` runs its stack no longer reaches the app.
// `em.execute()` and the inserts a flush writes go this way.
const callerAtExecute = new AsyncLocalStorage<CallerInfo | undefined>();

function patchDriverExecute(driver: DriverLike) {
  const execute = driver.execute;
  driver.execute = function (this: DriverLike, ...args: unknown[]) {
    let caller: CallerInfo | undefined;
    try {
      caller = traceCaller();
    } catch {
      // never let comment generation break query execution
    }
    return callerAtExecute.run(caller, () => execute.apply(this, args));
  };
}

function buildOnQuery(
  existingOnQuery: (sql: string, params: readonly unknown[]) => string,
): (sql: string, params: readonly unknown[]) => string {
  return (sql: string, params: readonly unknown[]): string => {
    // chain existing onQuery first
    sql = existingOnQuery(sql, params);

    try {
      if (alreadyHasTrailingComment(sql)) {
        return sql;
      }

      const caller = callerAtExecute.getStore() ?? traceCaller();
      const requestContext = als.getStore();
      const tags: Tag[] = [
        [WellKnownFields.dbDriver, "mikroorm"],
      ];
      pushW3CTraceContext(tags);
      if (caller?.file) {
        tags.push([WellKnownFields.file, caller.file]);
      }
      // The enclosing symbol is edit-stable provenance; absent for anonymous frames.
      if (caller?.symbol) {
        tags.push([WellKnownFields.funcName, caller.symbol]);
      }
      if (requestContext) {
        for (const key in requestContext) {
          // An unset field is left out, not sent as the string 'undefined' or 'null'.
          const value = requestContext[key];
          if (value === undefined || value === null) continue;
          tags.push([key, String(value)]);
        }
      }
      return appendComment(sql, serializeTags(tags));
    } catch {
      // never let comment generation break query execution
      return sql;
    }
  };
}

/**
 * Patches a MikroORM instance to append sqlcommenter tags to all queries.
 * Uses MikroORM's built-in `onQuery` configuration hook (available since v6.4).
 * Call this after `MikroORM.init()`.
 *
 * If an existing `onQuery` handler is already configured, it will be chained
 * (the existing handler runs first, then sqlcommenter tags are appended).
 *
 * @example
 * ```ts
 * import { MikroORM } from "@mikro-orm/core";
 * import { patchMikroORM } from "@query-doctor/sqlcommenter-mikroorm";
 *
 * const mikroORM = await MikroORM.init({
 *   dbName: "my-db",
 *   entities: [...],
 * });
 * const orm = patchMikroORM(mikroORM);
 * ```
 */
export function patchMikroORM<T extends MikroORMLike>(orm: T): T {
  const existingOnQuery = orm.config.get("onQuery");
  orm.config.set("onQuery", buildOnQuery(existingOnQuery));
  const driver = orm.config.getDriver?.() as Partial<DriverLike> | undefined;
  if (typeof driver?.execute === "function") {
    patchDriverExecute(driver as DriverLike);
  }
  return orm;
}
