const { AsyncLocalStorage } = require('async_hooks');

// AsyncLocalStorage carries the request's context along the promises its code awaits.
// Copying the context from whichever async resource triggered a new one, as this module
// did before, gave a request that awaited a promise another request created that other
// request's route.
const storage = new AsyncLocalStorage();

/**
 * Runs `next` in the request's context. Node emits a request's stream events, such as the
 * body a parser reads, from the socket, outside that context, so the events of `req` and
 * `res` are emitted in it as well.
 */
const runInContext = (data, req, res, next) => {
    for (const emitter of [req, res]) {
        const emit = emitter.emit;
        emitter.emit = function(...args) {
            return storage.run(data, () => emit.apply(this, args));
        };
    }
    storage.run(data, next);
};

const getContext = () => storage.getStore();

module.exports = { runInContext, getContext };
