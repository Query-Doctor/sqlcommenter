import { alreadyHasTrailingComment, appendComment, serializeTags, type Tag } from "./sqlcommenter.js";
import { als } from "./als.js";
import { pushW3CTraceContext } from "./tracing.js";
import { resolveFilePath } from "./path.js";
import { AsyncLocalStorage } from "node:async_hooks";

const LIBRARY_NAME = "sqlcommenter-typeorm";

type DataSourceLike = {
  createQueryRunner: (...args: any[]) => QueryRunnerLike;
  manager?: object;
};

type QueryRunnerLike = {
  query: (
    query: string,
    parameters?: any[],
    useStructuredResult?: boolean,
  ) => Promise<any>;
};

const PATCHED = Symbol("sqlcommenter-patched");

/**
 * Whether a path belongs to a library, Node or this integration rather than the app. It is
 * applied to both paths a frame has: the file V8 ran and the source file its map names.
 */
function isLibraryPath(path: string): boolean {
  if (path.includes("node_modules") || path.startsWith("node:")) {
    return true;
  }
  if (path.includes(`${LIBRARY_NAME}/test/`)) {
    return false;
  }
  return path.includes(LIBRARY_NAME);
}

function isValidCaller(line: string): boolean {
  // A query that waited on I/O resumes from Node's microtask queue, so a Node frame
  // (`node:internal/process/task_queues`) can sit below the ORM's frames, and an awaited
  // `Promise.all` adds a frame with no location at all. Neither is the app's code.
  const location = line.match(filepathRegex)?.[1];
  return location !== undefined && !line.includes("node_modules") && !isLibraryPath(location);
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

// Formatting a stack is the expensive step: under `--enable-source-maps`, Node maps every frame
// through its source map. The raw call sites V8 captures are unmapped and cheap to read, and one
// raw stack always formats to the same text, so the caller is resolved once per distinct raw
// stack and served from this cache after that.
const CALLER_CACHE_MAX = 5000;
const callerCache = new Map<string, CallerInfo | undefined>();
const returnCallSites = (_error: Error, callSites: NodeJS.CallSite[]) => callSites;

/**
 * The raw call sites above `traceCaller`. They cover every frame the formatted stack in
 * `traceCaller` holds (it spends one slot on `traceCaller` itself), so two calls with the same
 * raw frames always select the same frame and format it identically: the cache is keyed by them.
 * Stopping at the first frame outside `node_modules` would not be safe: in a bundled app that
 * frame can be this library's own code, shared by every caller.
 */
function rawCallSites(): NodeJS.CallSite[] | undefined {
  const previous = Error.prepareStackTrace;
  Error.prepareStackTrace = returnCallSites;
  try {
    const holder: { stack?: unknown } = {};
    Error.captureStackTrace(holder, traceCaller);
    // `stack` is formatted lazily, on first read, so it has to be read before the formatter is restored.
    const callSites = holder.stack;
    return Array.isArray(callSites) ? callSites : undefined;
  } finally {
    Error.prepareStackTrace = previous;
  }
}

export function traceCaller(): CallerInfo | undefined {
  const callSites = rawCallSites();
  const key = callSites?.map(String).join("\n");
  if (key !== undefined && callerCache.has(key)) {
    return callerCache.get(key);
  }
  const caller = callerFromStack(
    new Error().stack,
    callSites?.map((callSite) => ({
      file: callSite.getFileName() ?? undefined,
      functionName: callSite.getFunctionName() ?? undefined,
    })),
  );
  if (key !== undefined) {
    if (callerCache.size >= CALLER_CACHE_MAX) {
      callerCache.clear();
    }
    callerCache.set(key, caller);
  }
  return caller;
}

/** @internal Exposed for testing only */
export function _resetCallerCache() {
  callerCache.clear();
}

/** What V8 knows of a frame before formatting: the file it ran and the function's own name. */
export type RawFrame = { file?: string; functionName?: string };

/**
 * @internal Exported for testing only.
 * `stack` is an Error built in `traceCaller`, so its second line is `traceCaller`'s own frame.
 * `rawFrames` holds, for each frame below that one, what V8 knows of it before formatting.
 *
 * Under source maps the formatted stack names a frame's source file, which a library's map can
 * place outside `node_modules`: TypeORM 1.x maps `node_modules/typeorm/query-builder/*.js` to
 * `src/query-builder/*.ts` beside `node_modules`, where it reads as the app's code. A frame is
 * the app's only when neither the file V8 ran nor its source file belongs to a library; the
 * second still matters when a bundle puts the libraries into the app's own file.
 */
export function callerFromStack(stack: string | undefined, rawFrames?: RawFrame[]): CallerInfo | undefined {
  if (!stack) {
    return;
  }
  // skip 1 line for `Error:`, 1 line for the caller of the current function
  const stackLines = stack.split("\n").slice(2);
  // Each formatted frame is one line, in the order of the raw frames. A formatter that breaks
  // that pairing leaves the formatted frames as the only evidence.
  const paired =
    rawFrames !== undefined &&
    stackLines.length === Math.min(rawFrames.length, Math.max(Error.stackTraceLimit - 1, 0));
  const index = stackLines.findIndex((line, index) => {
    const ranFile = paired ? rawFrames[index].file : undefined;
    return isValidCaller(line) && !(ranFile !== undefined && isLibraryPath(ranFile));
  });
  if (index < 0) {
    return;
  }
  const methodCaller = stackLines[index];
  const match = methodCaller.match(filepathRegex);
  if (!match) {
    return;
  }
  // V8 prints a function with no name of its own after the object it was called on: an arrow
  // passed to setTimeout prints as `Timeout._onTimeout`, which names Node's timer, not the app.
  const unnamed = paired && !rawFrames[index].functionName;
  return { file: resolveFilePath(match[1]), symbol: unnamed ? undefined : extractSymbol(methodCaller) };
}

const WellKnownFields = {
  dbDriver: "db_driver",
  file: "file",
  funcName: "func_name",
  route: "route",
} as const;

function patchQueryRunnerPrototype(proto: any) {
  if (proto[PATCHED]) {
    return;
  }
  const originalQuery = proto.query;
  if (typeof originalQuery !== "function") {
    console.debug(
      "Invalid QueryRunner prototype. Missing `query`, did TypeORM change its API?",
      proto,
    );
    return;
  }
  proto.query = new Proxy(originalQuery, {
    async apply(target, thisArg, args) {
      try {
        const [query] = args;
        if (typeof query === "string" && !alreadyHasTrailingComment(query)) {
          const caller = traceCaller() ?? entryCaller.getStore();
          const requestContext = als.getStore();
          const tags: Tag[] = [
            [WellKnownFields.dbDriver, "typeorm"],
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
          const sqlComment = serializeTags(tags);
          args[0] = appendComment(query, sqlComment);
        }
      } catch {
        // never let comment generation break query execution
      }
      return Reflect.apply(target, thisArg, args);
    },
  });
  proto[PATCHED] = true;
}

/**
 * The app's call into an EntityManager method, taken when the call begins.
 *
 * A query's own stack does not always reach the app. V8 follows an awaited promise back to the
 * async function awaiting it, but not a promise an async function returns without awaiting, and
 * TypeORM does that: `async insert() { return this.createQueryBuilder()...execute() }`. Once
 * `execute` awaits, the INSERT it sends has no app frame below it, so `repository.insert()` sent
 * no `file`. Every Repository method goes through the EntityManager, and the app's frame is on
 * the stack when an EntityManager method is called, so the caller is taken there and carried to
 * the query. A query uses it only when its own stack has no app frame.
 */
const entryCaller = new AsyncLocalStorage<CallerInfo>();
// True while an EntityManager method runs synchronously: the methods it calls inside TypeORM
// would find the same app frame, so they skip the stack walk.
let inEntry = false;

function patchEntityManager(manager: object) {
  for (
    let proto = Object.getPrototypeOf(manager);
    proto && proto !== Object.prototype && !Object.prototype.hasOwnProperty.call(proto, PATCHED);
    proto = Object.getPrototypeOf(proto)
  ) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, name);
      if (name === "constructor" || typeof descriptor?.value !== "function") {
        continue;
      }
      const original = descriptor.value;
      proto[name] = function (this: unknown, ...args: unknown[]) {
        if (inEntry) {
          return Reflect.apply(original, this, args);
        }
        // An entry with no app frame of its own, such as TypeORM calling the manager after an
        // await, keeps the caller of the entry that led to it.
        let caller: CallerInfo | undefined;
        try {
          caller = traceCaller();
        } catch {
          // never let caller tracing break the call
        }
        inEntry = true;
        try {
          return caller
            ? entryCaller.run(caller, () => Reflect.apply(original, this, args))
            : Reflect.apply(original, this, args);
        } finally {
          inEntry = false;
        }
      };
    }
    proto[PATCHED] = true;
  }
}

/**
 * Patches a TypeORM DataSource to append sqlcommenter tags to all queries.
 * Call this after creating the DataSource (before or after initialize).
 *
 * @example
 * ```ts
 * import { DataSource } from "typeorm";
 * import { patchTypeORM } from "@query-doctor/sqlcommenter-typeorm";
 *
 * const dataSource = patchTypeORM(new DataSource({
 *   type: "postgres",
 *   url: process.env.DATABASE_URL,
 * }));
 * ```
 */
export function patchTypeORM<T extends DataSourceLike>(dataSource: T): T {
  const originalCreateQueryRunner = dataSource.createQueryRunner;
  dataSource.createQueryRunner = new Proxy(originalCreateQueryRunner, {
    apply(target, thisArg, args) {
      const queryRunner = Reflect.apply(target, thisArg, args);
      const proto = Object.getPrototypeOf(queryRunner);
      patchQueryRunnerPrototype(proto);
      return queryRunner;
    },
  });
  if (dataSource.manager) {
    patchEntityManager(dataSource.manager);
  }
  return dataSource;
}
