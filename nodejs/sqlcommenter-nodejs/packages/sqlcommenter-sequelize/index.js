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
const {traceCaller} = require('./caller');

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
 * passing the excludes parameter will result in each item being excluded from
 * the commenter output
 * 
 * @param {Object} sequelize 
 * @param {Object} include - A map of values to be optionally included.
 * @param {Object} options - A configuration object specifying where to collect trace data from. Accepted fields are:
 *  TraceProvider: Should be either 'OpenCensus' or 'OpenTelemetry', indicating which library to collect trace data from.
 * @return {void}
 */
exports.wrapSequelize = (sequelize, include={}, options={}) => {

    /* c8 ignore next 2 */
    if (sequelize.___alreadySQLCommenterWrapped___)
        return;

    const run = sequelize.dialect.Query.prototype.run;
    const version = sequelizeVersion(sequelize);
    const driver = version ? `sequelize:${version}` : 'sequelize';

    // Please don't change this prototype from an explicit function
    // to use arrow functions lest we'll get bugs with not resolving "this".
    sequelize.dialect.Query.prototype.run = function(sql, sql_options) {

        // If a comment already exists, do not insert a new one.
        // See internal issue #20.
        if (hasTrailingComment(sql)) // Just proceed with the next function ASAP
            return run.apply(this, [sql, sql_options]);

        const comments = {
            client_timezone: this.sequelize.options.timezone,
            db_driver: driver
        };
        
        if (sequelize.__middleware__) {
            const context = hook.getContext();
            if (context && context.req) {
                comments.method = context.req.method;
                comments.route = matchedRoute(context.req);
            }
        }

        attachCaller(include, comments);

        // Add trace context to comments, depending on the provider.
        provider.attachComments(options.TraceProvider, comments);
    
        // Filter out keys whose values are undefined or aren't to be included by default.
        const filtering = typeof include === 'object' && include && Object.keys(include).length > 0; 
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
               
        if (commentStr && commentStr.length > 0)
            sql = appendComment(sql, `/*${commentStr}*/`);
        
        return run.apply(this, [sql, sql_options]);
    }

    // Finally mark the object as having already been wrapped.
    sequelize.___alreadySQLCommenterWrapped___ = true;
}

/**
 * The version of the Sequelize that made `sequelize`, read from its class. This package does not
 * depend on sequelize, so requiring it fails where the package is installed apart from the app's
 * sequelize, as a `file:` or linked dependency is; it is required only when the instance gives no
 * version, and its failure leaves the version out.
 */
const sequelizeVersion = (sequelize) => {
    const own = sequelize.constructor && sequelize.constructor.version;
    if (own)
        return own;
    try {
        return require('sequelize').version;
    } catch (err) {
        return undefined;
    }
};

/**
 * All available variables for the commenter are on the `util.fields` object
 * passing the include parameter will result items not available in that map
 * only being included in the comment.
 * 
 * @param {Object} sequelize
 * @param {Object} include - A map of variables to include. If unset, we'll use default attributes.
 * @param {Object} options - A configuration object specifying where to collect trace data from. Accepted fields are:
 *  TraceProvider: Should be either 'OpenCensus' or 'OpenTelemetry', indicating which library to collect trace data from.
 * @return {Function} A middleware that is compatible with the express framework. 
 */
exports.wrapSequelizeAsMiddleware = (sequelize, include=null, options) => {

    exports.wrapSequelize(sequelize, include, options);

    return (req, res, next) => {
        sequelize.__middleware__ = true;
        hook.runInContext({ req: req }, req, res, next);
    }
}
