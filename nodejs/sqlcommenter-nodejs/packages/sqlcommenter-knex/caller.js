// Finds the app code that sent a query. Ported from the typeorm package's
// src/index.ts, which the drizzle and mikroorm packages share by copy, with two
// changes: traceCaller raises Error.stackTraceLimit while it captures, and a
// closure is named after the function that holds it; see below.

const { AsyncLocalStorage } = require('node:async_hooks');
const { resolveFilePath } = require('./path');

const LIBRARY_NAME = 'sqlcommenter-knex';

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
// through its source map. One raw stack always formats to the same text, so the caller is
// resolved once per distinct raw stack and served from this cache after that.
const CALLER_CACHE_MAX = 5000;
const callerCache = new Map();
const returnCallSites = (_error, callSites) => callSites;

/**
 * The raw frames above `below`, read from the call sites V8 captures, which are unmapped and
 * cheap to read. They cover every frame the formatted stack in `traceCaller` holds (it spends one
 * slot on `traceCaller` itself), in the same order, so frame `i` here is line `i` there.
 *
 * @param {Function} below
 * @return {Array<Object>|undefined}
 */
function captureFrames(below) {
    const previous = Error.prepareStackTrace;
    Error.prepareStackTrace = returnCallSites;
    try {
        const holder = {};
        Error.captureStackTrace(holder, below);
        // `stack` is formatted lazily, on first read, so it has to be read before the formatter is restored.
        const callSites = holder.stack;
        if (!Array.isArray(callSites)) {
            return;
        }
        return callSites.map((callSite) => ({
            text: String(callSite),
            file: callSite.getFileName(),
            line: callSite.getLineNumber(),
            column: callSite.getColumnNumber(),
            // Where the function running in this frame starts.
            startLine: callSite.getEnclosingLineNumber(),
            startColumn: callSite.getEnclosingColumnNumber(),
        }));
    } finally {
        Error.prepareStackTrace = previous;
    }
}

// Knex runs a transaction callback from its own promise chain, so the app function that opened
// the transaction is no longer on the stack of the callback's queries. The frames that opened
// each enclosing transaction, innermost first, are kept here for those queries.
const openers = new AsyncLocalStorage();

/**
 * Runs `open`, which opens a transaction, with the frames that called it kept for the queries
 * the transaction's callback sends.
 *
 * @param {Function} open
 * @return {*} what `open` returns
 */
function withOpener(open) {
    const previousLimit = Error.stackTraceLimit;
    if (!(previousLimit >= STACK_TRACE_LIMIT)) {
        Error.stackTraceLimit = STACK_TRACE_LIMIT;
    }
    let frames;
    try {
        frames = captureFrames(withOpener);
    } catch (err) {
        // Never let finding the caller break the transaction.
    } finally {
        Error.stackTraceLimit = previousLimit;
    }
    if (!frames) {
        return open();
    }
    const outer = openers.getStore();
    return openers.run(outer ? frames.concat(outer) : frames, open);
}

/**
 * Names a closure after the function that holds it (SPEC.md 2.2), since V8 gives an arrow
 * passed as an argument no name. The holder is the first frame below the closure, in the same
 * file, whose call sits on the line where the closure starts and before it: that call is the one
 * the closure was written into, as in `knex.transaction(async (trx) => ...)`. When that frame is
 * a closure too, its own holder is looked for the same way. With no such frame, there is no name.
 *
 * @param {Array<Object>} frames
 * @param {number} index - The closure's frame.
 * @return {string|undefined}
 */
function holderSymbol(frames, index) {
    let closure = frames[index];
    for (let i = index + 1; i < frames.length; i++) {
        const frame = frames[i];
        if (frame.file !== closure.file || frame.line !== closure.startLine || !(frame.column <= closure.startColumn)) {
            continue;
        }
        const symbol = extractSymbol(`    at ${frame.text}`);
        if (symbol) {
            return symbol;
        }
        closure = frame;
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
        let frames = captureFrames(traceCaller);
        const opened = openers.getStore();
        if (frames && opened) {
            frames = frames.concat(opened);
        }
        // One set of raw frames always selects and formats the same caller, so it keys the cache.
        // Stopping at the first frame outside `node_modules` would not be safe: in a bundled app
        // that frame can be this library's own code, shared by every caller.
        const key = frames && frames.map((frame) => frame.text).join('\n');
        if (key !== undefined && callerCache.has(key)) {
            return callerCache.get(key);
        }
        const caller = callerFromStack(new Error().stack, frames);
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
 * `frames` are the same frames raw, from `captureFrames`, with any transaction opener's below.
 *
 * @param {string|undefined} stack
 * @param {Array<Object>} [frames]
 * @return {{file: string, symbol: (string|undefined)}|undefined}
 */
function callerFromStack(stack, frames) {
    if (!stack) {
        return;
    }
    // skip 1 line for `Error:`, 1 line for the caller of the current function
    const stackLines = stack.split('\n').slice(2);
    const index = stackLines.findIndex(isValidCaller);
    if (index < 0) {
        return;
    }
    const methodCaller = stackLines[index];
    const match = methodCaller.match(filepathRegex);
    if (match) {
        const symbol = extractSymbol(methodCaller) || (frames && holderSymbol(frames, index));
        return { file: resolveFilePath(match[1]), symbol };
    }
}

module.exports = { traceCaller, withOpener, callerFromStack, _resetCallerCache };
