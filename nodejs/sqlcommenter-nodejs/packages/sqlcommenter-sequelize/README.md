# sqlcommenter-sequelize

Appends a comment to every SQL statement Sequelize sends, naming the line of app code that sent
it. Tested with Sequelize 6 on Postgres 17, and with Express 4 and 5.

```sql
SELECT "id", "total" FROM "orders" AS "Order" WHERE "Order"."total" > 0 /*file='%2Fsrv%2Fapp%2Flib%2Forders.js%3A8%3A31',func_name='listOrders',method='GET',route='%2Forders%2F%3Aid'*/;
```

| Key | Sent by default | Value |
| --- | --- | --- |
| `file` | yes | `path:line:column` of the first stack frame outside `node_modules`, Node itself and this package |
| `func_name` | yes, when the function has a name | The function, as V8 prints it: `listOrders`, `OrderService.list` |
| `route` | yes, in a request handled by the middleware, once a route has matched | The Express route pattern, with the path its router is mounted at, such as `/api/orders/:id` |
| `method` | yes, in a request handled by the middleware | The request's HTTP method, such as `GET` |
| `db_driver` | no | `sequelize:<version>` |
| `client_timezone` | no | The `timezone` option Sequelize was created with |
| `traceparent`, `tracestate` | no | The active OpenTelemetry trace context |

### Installation

```shell
npm install @query-doctor/sqlcommenter-sequelize
```

### Usage

```javascript
const { Sequelize } = require('sequelize');
const { wrapSequelize } = require('@query-doctor/sqlcommenter-sequelize');

const sequelize = new Sequelize(process.env.DATABASE_URL);
wrapSequelize(sequelize);
```

With Express, use the middleware instead, which also adds `route` and `method`:

```javascript
const { wrapSequelizeAsMiddleware } = require('@query-doctor/sqlcommenter-sequelize');

app.use(wrapSequelizeAsMiddleware(sequelize));
```

Register it before your routes and before any middleware that queries. Each query reads the
route when it is sent: a query from middleware that runs before the router, such as a session
lookup, and every query of a request no route matches carry `method` and no `route`. A router
mounted with `app.use('/api', router)` adds `/api` to the route. Express keeps no pattern for a
mount path with parameters, so a router mounted at `/users/:id` adds the path it matched, such as
`/users/5`.

Both take an `include` map as their second argument. When it is given, only the keys it sets to
`true` are sent, except `file` and `func_name`, which are sent unless it sets them to `false`:

```javascript
wrapSequelize(sequelize, { db_driver: true, method: true, route: true, func_name: false });
```

A statement that already ends in a `/* */` comment is sent unchanged. The comment goes before a
trailing `;`, which Sequelize adds to the statements it generates.

### Where the call site comes from

The caller is read from the stack when Sequelize sends the statement. Node keeps async frames
only through `await`, so:

- a lazy association getter names the line that awaited it (`await order.getCustomer()`); a
  function that returns the getter's or a query's promise without awaiting it is not on the
  stack, and the app function that awaited it is named instead. A route handler whose result
  only a framework awaits names the app code below the framework, or gets no `file` when there
  is none;
- a query inside a `sequelize.transaction(async (t) => ...)` callback gets the callback's line,
  and the `func_name` of the function that called `sequelize.transaction`, which holds the
  arrow. That name is sent only when the arrow is written on the line of that call: a callback
  written in one function and passed to another that opens the transaction gets no `func_name`.
  In code minified onto one line, the name can be that of a function that runs the callback
  rather than the one that wrote it;
- `START TRANSACTION` and `COMMIT` are named after the line that awaited the transaction.

A path to a file that exists is sent as it is. A path to no file, as the source maps of a
relocated build can give, is rebuilt from its `src/` onto the project root: the nearest directory
above the working directory that holds a `tsconfig.json`, else the working directory.
