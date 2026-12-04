// Finds the app code that sent a query. Ported from the typeorm package's
// src/index.ts, which the drizzle and mikroorm packages share by copy, with one
// change: traceCaller raises Error.stackTraceLimit while it captures, see below.

const { resolveFilePath } = require('./path');

const LIBRARY_NAME = 'sqlcommenter-sequelize';

// (file.ts:12:12) or file.ts:12:12
const filepathRegex = /([^ (]*?:\d+:\d+)\)?$/;

function isValidCaller(line) {
    if (line.includes('node_modules')) {
        return false;
    }
    // A query that waited on I/O resumes from Node's microtask queue, so a Node frame
    // (`node:internal/process/task_queues`) can sit below the ORM's frames, and an awaited
    // `Promise.all` adds a frame with no location at all. Neither is the app's code.
    const match = line.match(filepathRegex);
    const location = match && match[1];
    if (!location || location.startsWith('node:')) {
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

/**
 * Pulls the enclosing function/method symbol out of a V8 stack frame. Named frames look like
 * `    at <symbol> (<location>)`; anonymous/top-level frames are `    at <location>` with no
 * symbol to capture, so we return nothing and the caller falls back to `file` alone.
 *
 * @param {string} frame
 * @return {string|undefined}
 */
function extractSymbol(frame) {
    const match = frame.match(/^\s*at (.+) \(/);
    if (!match) {
        return;
    }
    // V8 prefixes async frames with `async `; the symbol is what follows.
    const symbol = match[1].replace(/^async /, '');
    // Anonymous functions — including arrow-assigned methods that surface as
    // `Object.<anonymous>` in bundled/minified builds — carry no stable name.
    if (!symbol || symbol.includes('<anonymous>')) {
        return;
    }
    return symbol;
}

// Node keeps 10 frames by default. A knex query in a transaction resumes 10 frames below the
// app's own (measured on knex 3.3), so the app frame was cut off; 32 leaves room for hooks and
// nested ORM calls. An app that set a higher limit keeps its own.
const STACK_TRACE_LIMIT = 32;

// Formatting a stack is the expensive step: under `--enable-source-maps`, Node maps every frame
// through its source map. The raw call sites V8 captures are unmapped and cheap to read, and one
// raw stack always formats to the same text, so the caller is resolved once per distinct raw
// stack and served from this cache after that.
const CALLER_CACHE_MAX = 5000;
const callerCache = new Map();
const returnCallSites = (_error, callSites) => callSites;

/**
 * Keys the cache by every raw frame above `traceCaller`. That covers every frame the formatted
 * stack in `traceCaller` holds (it spends one slot on `traceCaller` itself), so two calls with the
 * same key always select the same frame and format it identically. Stopping at the first frame
 * outside `node_modules` would not be safe: in a bundled app that frame can be this library's own
 * code, shared by every caller.
 *
 * @return {string|undefined}
 */
function rawStackKey() {
    const previous = Error.prepareStackTrace;
    Error.prepareStackTrace = returnCallSites;
    try {
        const holder = {};
        Error.captureStackTrace(holder, traceCaller);
        // `stack` is formatted lazily, on first read, so it has to be read before the formatter is restored.
        const callSites = holder.stack;
        if (!Array.isArray(callSites)) {
            return;
        }
        return callSites.map(String).join('\n');
    } finally {
        Error.prepareStackTrace = previous;
    }
}

/**
 * The provenance captured from a single V8 stack frame: `file`, the source location
 * `path:line:col` resolved to the real project root, and `symbol`, the enclosing
 * function or method as V8 reports it (e.g. `UserService.list`), absent for
 * anonymous and top-level frames.
 *
 * @return {{file: string, symbol: (string|undefined)}|undefined}
 */
function traceCaller() {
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
function _resetCallerCache() {
    callerCache.clear();
}

/**
 * @internal Exported for testing only.
 * `stack` is an Error built in `traceCaller`, so its second line is `traceCaller`'s own frame.
 *
 * @param {string|undefined} stack
 * @return {{file: string, symbol: (string|undefined)}|undefined}
 */
function callerFromStack(stack) {
    if (!stack) {
        return;
    }
    // skip 1 line for `Error:`, 1 line for the caller of the current function
    const stackLines = stack.split('\n').slice(2);
    const methodCaller = stackLines.find(isValidCaller);
    if (!methodCaller) {
        return;
    }
    const match = methodCaller.match(filepathRegex);
    if (match) {
        return { file: resolveFilePath(match[1]), symbol: extractSymbol(methodCaller) };
    }
}

module.exports = { traceCaller, callerFromStack, _resetCallerCache };
