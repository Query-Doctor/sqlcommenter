// Copyright 2019 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

const {hasTrailingComment, appendComment, serializeKeyOrValue} = require('./util');
const provider = require('./provider');
const hook = require('./hooks');
const {traceCaller, withOpener} = require('./caller');

const defaultFields = {
    'method': true,
    'route': true,
    'tracestate': false,
    'traceparent': false,
};

// file and func_name name the app code that sent the statement. They are sent
// unless `include` sets them to false: an include map written before they existed
// would otherwise drop them.
const callerFields = ['file', 'func_name'];

const callerFieldIncluded = (include, key) => !(include && include[key] === false);

/**
 * Adds file and func_name for the app code that sent the statement, when that
 * code is in view and the fields are included.
 */
const attachCaller = (include, comments) => {
    if (!callerFields.some((key) => callerFieldIncluded(include, key)))
        return;
    let caller;
    try {
        caller = traceCaller();
    } catch (err) {
        // Never let finding the caller break the query.
        return;
    }
    if (!caller)
        return;
    comments.file = caller.file;
    if (caller.symbol)
        comments.func_name = caller.symbol;
};

/**
 * The matched route pattern, mount path included (`/api` + `/items/:id`), or undefined until a
 * route has matched. Express sets `req.route` only once the router matches, so this is read for
 * each query: middleware before the router, and a request no route matches, have none.
 *
 * `req.baseUrl` is the path the routers were mounted at as they matched this request, so a mount
 * path with parameters (`app.use('/users/:id', router)`) contributes its values, not its pattern:
 * Express keeps no mount pattern.
 */
const matchedRoute = (req) => {
    const path = req.route && req.route.path;
    if (path === undefined || path === null)
        return undefined;
    return `${req.baseUrl || ''}${String(path)}`;
};

/**
 * All available variables for the commenter are on the `util.fields` object
 * passing the include parameter will result in each item being excluded from
 * the commenter output
 * 
 * @param {Object} Knex
 * @param {Object} include - A map of values to be optionally included.
 * @param {Object} options - A configuration object specifying where to collect trace data from. Accepted fields are:
 *  TraceProvider: Should be either 'OpenCensus' or 'OpenTelemetry', indicating which library to collect trace data from.
 * @return {void}
 */
exports.wrapMainKnex = (Knex, include={}, options={}) => {

    /* c8 ignore next 2 */
    if (Knex.___alreadySQLCommenterWrapped___)
        return;

    const query = Knex.Client.prototype.query;

    // TODO: Contemplate patch for knex's stream prototype
    // in addition to the query for commenterization.

    // Please don't change this prototype from an explicit function
    // to use arrow functions lest we'll get bugs with not resolving "this".
    Knex.Client.prototype.query = function(conn, obj) {

        wrapTransaction(this);

        // If Knex.VERSION() is available, that means they are using a version of knex.js < 0.16.1
        // because as per https://github.com/tgriesser/knex/blob/master/CHANGELOG.md#0161---28-nov-2018
        // Knex.VERSION was removed in favour of `require('knex/package').version`

        const sqlStmt = typeof obj === 'string' ? obj : obj.sql;

        // If a comment already exists, do not insert a new one.
        // See internal issue #20.
        if (hasTrailingComment(sqlStmt)) // Just proceed with the next function ASAP
            return query.apply(this, [conn, obj]);

        const knexVersion = getKnexVersion(Knex);
        const comments = {
            db_driver: knexVersion ? `knex:${knexVersion}` : 'knex'
        };

        if (Knex.__middleware__) {
            const context = hook.getContext();
            if (context && context.req) {
                comments.method = context.req.method;
                comments.route = matchedRoute(context.req);
            }
        }

        attachCaller(include, comments);

        // Add trace context to comments, depending on the current provider.
        provider.attachComments(options.TraceProvider, comments);

        const filtering = typeof include === 'object' && include && Object.keys(include).length > 0; 
        // Filter out keys whose values are undefined or aren't to be included by default.
        const keys = Object.keys(comments).filter((key) => {
            if (callerFields.includes(key))
                return callerFieldIncluded(include, key) && comments[key];

            /* c8 ignore next 6 */
            if (!filtering)
                return defaultFields[key] && comments[key];

            // Otherwise since we are filtering, we have to
            // see if the field is included and if it set.
            return include[key] && comments[key];
        });

        // Finally sort the keys alphabetically.
        keys.sort();

        const commentStr = keys.map((key) => {
            const key_text = serializeKeyOrValue(key);
            const value_text = serializeKeyOrValue(comments[key]);
            return `${key_text}='${value_text}'`;
        }).join(',');

        if (!commentStr)
            return query.apply(this, [conn, obj]);

        const commented = appendComment(sqlStmt, `/*${commentStr}*/`);
        if (typeof obj === 'string') {
            obj = {sql: commented};
        } else {
            obj.sql = commented;
        }

        return query.apply(this, [conn, obj]);
    }

    // Finally mark the object as having already been wrapped.
    Knex.___alreadySQLCommenterWrapped___ = true;
}

const transactionWrapped = Symbol('sqlcommenter transaction wrapped');

/**
 * Wraps the `transaction` method of `client`'s dialect, once, so that a transaction callback's
 * queries name the function holding the callback (see withOpener). Each dialect defines its own
 * `transaction`, so the one wrapped is the one `client` reaches, found from the first statement
 * the dialect sends. A transaction opened before any statement was sent is not named this way.
 */
const wrapTransaction = (client) => {
    let owner = client;
    while (owner && !Object.prototype.hasOwnProperty.call(owner, 'transaction'))
        owner = Object.getPrototypeOf(owner);
    if (!owner || Object.prototype.hasOwnProperty.call(owner, transactionWrapped))
        return;
    const transaction = owner.transaction;
    owner.transaction = function(...args) {
        return withOpener(() => transaction.apply(this, args));
    };
    owner[transactionWrapped] = true;
};

const resolveKnexVersion = () => {

    try {
        return require('knex/package').version;
    } catch (err) {
        // Perhaps they are using an old version of knex.js.
        // That is because knex.js as per
        // https://github.com/tgriesser/knex/blob/master/CHANGELOG.md#0161---28-nov-2018
        // Knex.VERSION() was removed in favor of `require('knex/package').version`
        return null;
    }
};

// Since resolveKnexVersion performs expensive lookups by imports,
// we should ensure that this is resolved only once at start time.
const resolvedKnexVersion = resolveKnexVersion();

// Use getKnexVersion to find out the version of knex being used.
const getKnexVersion = (Knex) => {
    return Knex && typeof Knex.VERSION === 'function' ? Knex.VERSION() : resolvedKnexVersion;
}

/**
 * All available variables for the commenter are on the `util.fields` object
 * passing the include parameter will result items not available in that map
 * only being included in the comment.
 * 
 * @param {Object} Knex 
 * @param {Object} include - A map of variables to include. If unset, we'll use default attributes.
 * @param {Object} options - A configuration object specifying where to collect trace data from. Accepted fields are:
 *  TraceProvider: Should be either 'OpenCensus' or 'OpenTelemetry', indicating which library to collect trace data from.
 * @return {Function} A middleware that is compatible with the express framework.
 */
exports.wrapMainKnexAsMiddleware = (Knex, include=null, options) => {

    exports.wrapMainKnex(Knex, include, options);

    return (req, res, next) => {
        Knex.__middleware__ = true;
        hook.runInContext({ req: req }, req, res, next);
    }
}
