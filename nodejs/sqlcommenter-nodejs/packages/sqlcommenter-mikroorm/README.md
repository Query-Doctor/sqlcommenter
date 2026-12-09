# @query-doctor/sqlcommenter-mikroorm

SQLCommenter support for MikroORM >= 6.4.0.

Uses MikroORM's built-in `onQuery` configuration hook — no monkey-patching required.

Emits the following fields into the query:

| name          | included by default? | description                                                     |
| ------------- | -------------------- | --------------------------------------------------------------- |
| db_driver     | Yes                  | The driver used to connect to the database. (MikroORM)          |
| file          | Yes                  | The file that the query was executed in.                        |
| func_name     | Yes, if named        | The function/method that built the query. Omitted if anonymous. |
| route         | No                   | The route that the query was executed in.                       |
| method        | No                   | The http method for the request that the query was executed in. |
| anything else | No                   | Any other information that the user wants to add to the query.  |

It also emits the trace context, if available.

### Installation

```shell
npm install @query-doctor/sqlcommenter-mikroorm
pnpm add @query-doctor/sqlcommenter-mikroorm
```

### Usage

Simply call `patchMikroORM` on your MikroORM instance after initialization.

Before:

```ts
import { MikroORM } from "@mikro-orm/postgresql";

const orm = await MikroORM.init({
  dbName: "my-db",
  entities: [...],
});
```

After:

```ts
import { MikroORM } from "@mikro-orm/postgresql";
import { patchMikroORM } from "@query-doctor/sqlcommenter-mikroorm";

const mikroORM = await MikroORM.init({
  dbName: "my-db",
  entities: [...],
});
const orm = patchMikroORM(mikroORM);
```

### Emitting route information

To include route information in the comments, patching MikroORM by itself is not enough. You need to use the `withRequestContext` function to pass along relevant information to the query comments.

You can add any arbitrary information to the request context aside from `route`, `method` and `controller`.

Here are some examples of how to use it with different frameworks:

#### Express

Use the first-party middleware. It works with Express 4 and 5:

```ts
import { sqlcommenterExpress } from "@query-doctor/sqlcommenter-mikroorm/express";

app.use(sqlcommenterExpress());
app.get("/items/:id", handler); // its queries carry route='/items/:id'
```

Register it with `app.use` before your routes and before any middleware that queries the
database. Pass `context` to add fields: `sqlcommenterExpress({ context: (req) => ({ tenant: req.get("x-tenant") }) })`.

What to expect:

- Express picks a route only when it reaches the route's handlers, so the route is read when
  each query runs. A query in a route handler carries the route pattern, with the router's
  mount path in front (`/api` + `/items/:id`).
- A query issued before a route matches (in global middleware such as a session lookup), and
  every query of a request no route matches, carries `method` but no `route`.
- A router mounted on a path with parameters (`app.use("/users/:id", router)`) contributes the
  path it matched (`/users/42`), not the pattern, so each value becomes its own route.

Don't read `req.route` in your own `app.use` middleware: Express hasn't set it there yet, so
`req.route.path` throws on every request.

#### Hono

Hono 4.8 or later:

```ts
import { withRequestContext } from "@query-doctor/sqlcommenter-mikroorm/http";
import { matchedRoutes } from "hono/route";

app.use((c, next) => {
  const context = {
    method: c.req.method,
    // Read when each query runs: the route whose handler is running then. Middleware added
    // with `app.use` matches as method "ALL", and gives no route.
    get route() {
      const running = matchedRoutes(c)[c.req.routeIndex];
      return running && running.method !== "ALL" ? running.path : undefined;
    },
  };
  return withRequestContext(context, next);
});
```

Register it before your routes and any middleware that queries the database. A query from a
route's handler carries that route's pattern, with the path a sub-app is mounted at in front
(`/api/things/:id`). Queries from `app.use` middleware, from a request no route matches, and from
a route added with `app.all()`, which Hono records like middleware, carry `method` but no `route`.
Middleware added for a method, such as `app.get("/admin/*", auth)`, is a route to Hono: its
queries carry `/admin/*`, and so do those of a request it matched that then finds no route.

#### Fastify

The recommended way is the first-party plugin, which wires everything correctly. It works with Fastify 4 and 5:

```ts
import { sqlcommenterFastify } from "@query-doctor/sqlcommenter-mikroorm/fastify";

// Register it BEFORE any plugin whose hooks issue queries (e.g. auth), so the context
// is already open when those hooks run.
await app.register(sqlcommenterFastify);
await app.register(authPlugin);
```

It hooks `onRequest`, so it tags queries from the **entire request lifecycle** — including queries
issued in other plugins' `onRequest`/`preHandler` hooks — not just the route handler. Pass
`context` to add extra fields:

```ts
await app.register(sqlcommenterFastify, {
  context: (request) => ({ controller: "items" }),
});
```

##### Doing it manually

If you'd rather wire it yourself with `withRequestContext`, two things are easy to get wrong:

- **Register the hook globally with [`fastify-plugin`](https://github.com/fastify/fastify-plugin).**
  A plain `app.register(plugin)` encapsulates the `onRequest` hook, so it silently does **not**
  apply to routes registered in the parent scope — you get no `route`/`method` tags and no error.
- **Hook `onRequest` (not the route handler), registered before any plugin whose hooks issue
  queries** (e.g. an auth plugin that resolves a session in its own `onRequest`/`preHandler`).
  Wrapping only the handler misses those earlier queries.

```ts
import fp from "fastify-plugin";
import { withRequestContext } from "@query-doctor/sqlcommenter-mikroorm/http";

const sqlcommenter = fp((app, _opts, done) => {
  app.addHook("onRequest", (request, _reply, next) => {
    withRequestContext(
      {
        // `routeOptions.url` is the matched route pattern, on Fastify 4.10 or later. (The plugin
        // above also covers 4.0 to 4.9.) `routerPath` was removed in Fastify v5.
        // It is undefined for a request no route matches, and the comment then has no `route`.
        // Don't fall back to `request.url`: it carries the query string, and makes a route per URL.
        route: request.routeOptions?.url,
        method: request.method,
      },
      next
    );
  });
  done();
});

await app.register(sqlcommenter); // before auth, etc.
```

#### NestJS

On NestJS's default Express platform, add the Express middleware in `main.ts`:

```ts
import { NestFactory } from "@nestjs/core";
import { sqlcommenterExpress } from "@query-doctor/sqlcommenter-mikroorm/express";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.use(sqlcommenterExpress());
  await app.listen(3000);
}
bootstrap();
```

A controller's queries carry its route pattern: `@Controller("users")` with `@Get(":id")` gives
`/users/:id`, with a global prefix in front (`/api/users/:id`). Queries from Nest middleware run
before Express matches a route, so they carry `method` but no `route`. Don't send `req.path` from
a `NestMiddleware`: it is a path, not a pattern, and under `forRoutes("*")` it is `/` for every
request.
