# QueryDoctor.SqlCommenter.Dapper

Adds a [SQLCommenter](https://google.github.io/sqlcommenter/) comment to every statement Dapper
sends, naming the file, line and method in your code that issued it.

Wrap the connection you hand to Dapper:

```csharp
using QueryDoctor.SqlCommenter.Dapper;

await using var connection = new SqlCommenterConnection(dataSource.CreateConnection());
var orders = await connection.QueryAsync<Order>(
    "select * from orders where status = @status", new { status });
```

A query issued at line 42, column 22 of `/srv/app/Orders/OrderQueries.cs`, inside `ListAsync`,
reaches Postgres as:

```sql
select * from orders where status = $1/*db_driver='dapper',file='%2Fsrv%2Fapp%2FOrders%2FOrderQueries.cs%3A42%3A22',func_name='OrderQueries.ListAsync'*/
```

The values are encoded the way the other packages in this repository encode them, so a reader of
one reads the other.

## What it tags

- `file`: path, line and column of the first stack frame that is your code. Frames from Dapper
  and its extensions (`Dapper.*`), Npgsql, `System.*`, `Microsoft.*` and this package are skipped,
  and so are the methods Dapper emits at runtime. The path is the one the compiler wrote into the
  debug symbols: the absolute path of the source file at build time, unless the build maps paths
  (`PathMap`, or `ContinuousIntegrationBuild` with Source Link), in which case it reads like
  `/_/src/...`.
- `func_name`: `SimpleClassName.Method`, with nested classes joined by `.`. An async method or an
  iterator is named as written, not after its compiler-generated `MoveNext`; a local function by
  its own name; a lambda after the method that holds it. Omitted in top-level statements.
- `db_driver`: always `dapper`.
- `route` and `method`: the route pattern and HTTP method of the ASP.NET Core request the
  statement is sent in, once the app registers `IHttpContextAccessor` (see below). A statement sent outside a
  request, from a background job, a console command or a test, carries neither.

`file` needs your app's debug symbols: a `.pdb` beside the `.dll`, or embedded with
`<DebugType>embedded</DebugType>`. The SDK writes one in Debug and Release, and `dotnet publish`
copies it. Without symbols, for example with `<DebugType>none</DebugType>`, the comment carries
`db_driver` and `func_name` only. In a Release build the JIT can inline a small method into its
caller, and the frame then names the caller.

An unbuffered query (`buffered: false`) runs when it is first enumerated, so it is tagged with the
line of the `foreach` that reads it. Dapper has no lazy-loaded associations and issues no queries
of its own, so every tagged statement was issued by code that called Dapper. Code from another
library that calls Dapper counts as your code: the tag names that library's frame.

A statement that already ends in a comment is sent unchanged, a trailing `;` stays last, and a
stored procedure call (`CommandType.StoredProcedure`) is sent without a comment, since its command
text is the procedure's name. When one command holds several statements, Npgsql sends them one by
one and only the last carries the comment.

Only the database sees the comment. `CommandText` reads back as Dapper or your code set it.

The comment differs per call site, so a query issued from several places reaches Npgsql as
several SQL strings. With automatic preparation on (`Max Auto Prepare`), each string is prepared
on its own; repeated calls from one place share one. pg_stat_statements ignores comments when it
groups queries, so its entries do not multiply.

## Request tags

They are on in any ASP.NET Core app that registers `IHttpContextAccessor`, as this line does, and
as ASP.NET Core Identity's `AddIdentity` does:

```csharp
builder.Services.AddHttpContextAccessor();
```

A query sent from `app.MapGet("/orders/{id}", ...)` then reaches Postgres as:

```sql
select * from orders where id = $1/*db_driver='dapper',file='%2Fsrc%2Fapp%2FOrders%2FOrderQueries.cs%3A42%3A22',func_name='OrderQueries.GetAsync',method='GET',route='%2Forders%2F%7Bid%7D'*/
```

- `route` is `RouteEndpoint.RoutePattern.RawText` of the endpoint routing matched, never the
  request path, with a leading `/` added when it lacks one, as it does for a controller's attribute
  route: `/api/orders/{id}`, like `/orders/{id}` from a minimal API and the routes every other
  integration in this repository sends. Before routing has matched an endpoint, as in middleware
  that runs ahead of it, there is no `route`.
  - A `WebApplication` routes before any middleware added with `app.Use`, unless the app calls
    `UseRouting` itself, so a session lookup in such middleware carries the route the request
    matched. Middleware placed ahead of `UseRouting`, and of `UsePathBase`, which in a
    `WebApplication` routes as well, sends `method` and no `route`.
  - A request no endpoint matches, a 404, or one whose path matches but whose method does not, a
    405, sends `method` and no `route`. Nothing of its path or query string is sent.
  - `MapGroup` prefixes and `[Area]`/`[Route]` prefixes are part of the pattern:
    `/api/shops/{shopId}/items/{id}`.
  - A conventionally routed action sends the route's template, such as
    `/{controller=Home}/{action=Index}/{id?}`, shared by every action it reaches. This package
    sends no `controller` or `action` to tell them apart.
  - A prefix that `app.Map("/admin", ...)` or `UsePathBase` strips into `PathBase` is not in any
    pattern, so the route lacks it. It is not added from the request, whose text is the client's.
- `method` is `HttpContext.Request.Method`. An empty one, as on an `HttpContext` made outside a
  server, is left out.
- The keys are read when the command is created, like the call site. A call site reached from two
  routes sends two SQL texts, one per route.

The request is read through an `HttpContextAccessor` of the package's own. Every instance reads one
static `AsyncLocal`, which ASP.NET Core fills for each request once any `IHttpContextAccessor` is
registered, and which follows the request into async handlers and actions. An app that registers
its own `IHttpContextAccessor` implementation instead of `HttpContextAccessor` gets no request keys.

There is no registration of this package's own, so an app that also uses
`QueryDoctor.SqlCommenter.EFCore` registers the accessor once and both packages send `route` and
`method`.

This package compiles against ASP.NET Core but does not depend on it: the framework reference is
private, so the package declares no ASP.NET Core dependency. It looks up ASP.NET Core by name once,
and in a console app or worker, where it is not loadable, never loads it and runs on the plain .NET
runtime.

## How it hooks in

Dapper has no interception API: its methods are extension methods that call
`connection.CreateCommand()`, set `CommandText`, and execute. `SqlCommenterConnection` is a
`DbConnection` that forwards everything to the connection it wraps, and returns commands that add
the comment when they execute.

The caller is read when the command is created. Dapper creates it before its first `await`, so
the app's frames are still on the stack; by the time an async query executes, after Dapper has
awaited opening the connection, they may not be.

A command's `Connection` is the wrapped `NpgsqlConnection`, not the wrapper. Dapper reads that
type name to decide that Postgres takes array parameters, which keeps `= ANY(@ids)` working.

A transaction begun on the wrapper is a `SqlCommenterTransaction`, whose `Connection` is the
wrapper, so code that queries through `transaction.Connection` is tagged. Code that needs the
driver's own transaction, such as a command created on `connection.Inner` or EF Core's
`UseTransaction`, takes `transaction.Inner`.

Commands you create on `connection.Inner` are not tagged, and the wrapper does not offer
`DbBatch` (`CanCreateBatch` is false).

## Versions

Builds for .NET 8 and later and depends on nothing but the runtime; request tags need ASP.NET Core,
which an app that registers them already has. Tested on .NET 10 and 11 with Dapper 2.1.1 and
2.1.100 and Npgsql 11, against Postgres 17, with request tags served by ASP.NET Core's test server.

## Tests

```shell
dotnet test --project test/QueryDoctor.SqlCommenter.Dapper.Tests
dotnet test --project test/QueryDoctor.SqlCommenter.Dapper.Tests -p:TestTargetFramework=net11.0 -p:DapperVersion=2.1.1
```

The end-to-end tests need a Postgres with `pg_stat_statements` loaded, named in
`SQLCOMMENTER_PG` as `user:password@host:port/db`; without it they are skipped.
