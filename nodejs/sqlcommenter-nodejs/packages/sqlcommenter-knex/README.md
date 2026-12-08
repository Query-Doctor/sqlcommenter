# sqlcommenter-knex

Appends a comment to every SQL statement Knex.js sends, naming the line of app code that sent
it. Tested with knex 3 on Postgres 17, and with Express 4 and 5.

```sql
select "id", "total" from "orders" where "total" > $1 /*file='%2Fsrv%2Fapp%2Flib%2Forders.js%3A6%3A24',func_name='listOrders',method='GET',route='%2Forders%2F%3Aid'*/
```

| Key | Sent by default | Value |
| --- | --- | --- |
| `file` | yes | `path:line:column` of the first stack frame outside `node_modules`, Node itself and this package |
| `func_name` | yes, when the function has a name | The function, as V8 prints it: `listOrders`, `OrderService.list` |
| `route` | yes, in a request handled by the middleware, once a route has matched | The Express route pattern, with the path its router is mounted at, such as `/api/orders/:id` |
| `method` | yes, in a request handled by the middleware | The request's HTTP method, such as `GET` |
| `db_driver` | no | `knex:<version>`, or `knex` when the package cannot find knex's version |
| `traceparent`, `tracestate` | no | The active OpenTelemetry trace context |

### Installation

```shell
npm install @query-doctor/sqlcommenter-knex
```

### Usage

```javascript
const Knex = require('knex');
const { wrapMainKnex } = require('@query-doctor/sqlcommenter-knex');

wrapMainKnex(Knex);
const knex = Knex({ client: 'pg', connection: process.env.DATABASE_URL });
```

With Express, use the middleware instead, which also adds `route` and `method`:

```javascript
const { wrapMainKnexAsMiddleware } = require('@query-doctor/sqlcommenter-knex');

app.use(wrapMainKnexAsMiddleware(Knex));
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
wrapMainKnex(Knex, { db_driver: true, method: true, route: true, func_name: false });
```

A statement that already ends in a `/* */` comment is sent unchanged. The comment goes before a
trailing `;`.

### Where the call site comes from

The caller is read from the stack when Knex sends the statement. Node keeps async frames only
through `await`, so:

- a function that returns a query without awaiting it (`return knex('orders')`) is not on the
  stack; the app function that awaited it is named instead. A route handler whose result only a
  framework awaits names the app code below the framework, or gets no `file` when there is none;
- a query inside a `knex.transaction(async (trx) => ...)` callback gets the callback's line, and
  the `func_name` of the function that called `knex.transaction`, which holds the arrow. That
  name is sent only when the arrow is written on the line of that call: a callback written in one
  function and passed to another that opens the transaction gets no `func_name`, and so does one
  in a transaction opened before the process sent its first statement. In code minified onto one
  line, the name can be that of a function that runs the callback rather than the one that wrote
  it;
- `BEGIN` is named after the line that awaited the transaction; `COMMIT` has no app frame on
  its stack and gets no `file`.

A path to a file that exists is sent as it is. A path to no file, as the source maps of a
relocated build can give, is rebuilt from its `src/` onto the project root: the nearest directory
above the working directory that holds a `tsconfig.json`, else the working directory.
