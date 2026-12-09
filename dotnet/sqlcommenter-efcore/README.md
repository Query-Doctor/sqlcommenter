# QueryDoctor.SqlCommenter.EFCore

EF Core interceptor that appends [SQLCommenter](https://google.github.io/sqlcommenter/)-formatted comments to SQL queries for query attribution and observability.

## Installation

```bash
dotnet add package QueryDoctor.SqlCommenter.EFCore
```

## Quick Start

```csharp
// In your DbContext configuration or Program.cs
options.UseSqlServer(connectionString).AddSqlCommenter();
```

This appends a comment naming the code that issued each SQL statement EF Core sends. A query
issued at line 42, column 22 of `/srv/app/Orders/OrderQueries.cs`, inside `ListAsync`, reaches the
database as:

```sql
SELECT o."Id", o."Status" FROM "Orders" AS o WHERE o."Status" = @p0 /*db_driver='efcore',file='%2Fsrv%2Fapp%2FOrders%2FOrderQueries.cs%3A42%3A22',framework='efcore%3A8.0',func_name='OrderQueries.ListAsync'*/
```

## Tags

| Tag | Description | Example |
|-----|-------------|---------|
| `action` | The controller action's method name, or the value given to `SetContext` | `GetUser` |
| `controller` | The controller's name without the `Controller` suffix, or the value given to `SetContext` | `Users` |
| `db_driver` | Always `efcore` | `efcore` |
| `file` | Path, line and column of the code that issued the statement | `/srv/app/Orders/OrderQueries.cs:42:22` |
| `framework` | EF Core version | `efcore:8.0` |
| `func_name` | `SimpleClassName.Method` of that code | `OrderQueries.ListAsync` |
| `method` | The request's HTTP method | `GET` |
| `route` | The route pattern of the request's endpoint, never its path | `/api/users/{id}` |

With request tags on (see below), `route` and `method` come from the request a statement is
sent in, and a statement sent outside a request, from a background job, a console command or a
test, gets no request keys.

Stack inspection also sets `controller` and `action` when the first frame of your code is a
controller method, sync or async: `controller` is its class name without the `Controller` suffix,
and `action` its name. In a synchronous controller method it sets `method` from an `[HttpGet]`-style
attribute on it, as it did before request tags existed.

`file` and `func_name` come from the first stack frame that is your code. Frames from this package,
`Microsoft.*` (EF Core and its SQL Server, SQLite and other providers, ASP.NET Core), `System.*`,
the Npgsql, Pomelo, MySql, Oracle, FirebirdSql and IBM providers and drivers, `EFCore.*`
extensions, lazy-loading proxies and compiled query delegates are skipped.

- `file` is the path the compiler wrote into your app's debug symbols: the absolute path of the
  source file at build time, unless the build maps paths (`PathMap`, or `ContinuousIntegrationBuild`
  with Source Link), in which case it reads like `/_/src/...`. It is never shortened. The column is
  sent when the symbols give one. Without debug symbols, for example with
  `<DebugType>none</DebugType>`, there is no `file`.
- `func_name` names an async method or an iterator as written, not after its compiler-generated
  `MoveNext`; a lambda after the method that holds it; a local function by its own name; nested
  classes joined by `.`. It is left out in top-level statements.

The caller is read when EF Core creates the command. An async query that has to open a new
connection, or an async `SaveChanges` that waits on the network before a command, resumes without
your frames on the stack. The caller seen when that open, or that `SaveChanges`, began is used
instead. When no frame of your code is found, the statement is sent without a comment.

## Request tags

They are on in any ASP.NET Core app that registers `IHttpContextAccessor`, as this line does, and
as ASP.NET Core Identity's `AddIdentity` does:

```csharp
builder.Services.AddDbContext<ShopContext>(options => options.UseNpgsql(connectionString).AddSqlCommenter());
builder.Services.AddHttpContextAccessor();
```

A statement sent while ASP.NET Core serves a request then carries the request's `route` and
`method`, and `controller` and `action` when the endpoint is a controller action, even when the
statement comes from a service the action calls. A query sent from an async action of
`UsersController`, routed by `[Route("api/users")]` and `[HttpGet("{id}")]`, reaches the database as:

```sql
SELECT u."Name" FROM "Users" AS u WHERE u."Id" = @p0 /*action='GetAsync',controller='Users',db_driver='efcore',file='%2Fsrc%2Fapp%2FUsersController.cs%3A18%3A9',framework='efcore%3A8.0',func_name='UsersController.GetAsync',method='GET',route='%2Fapi%2Fusers%2F%7Bid%7D'*/
```

- `route` is `RouteEndpoint.RoutePattern.RawText` of the endpoint routing matched, with a leading
  `/` added when it lacks one, as it does for an attribute route: `/api/users/{id}`, like
  `/users/{id}` from `app.MapGet("/users/{id}", ...)` and the routes every other integration in
  this repository sends. Before routing has matched an endpoint, as in middleware that runs ahead
  of it, there is no `route`.
  - A `WebApplication` routes before any middleware added with `app.Use`, unless the app calls
    `UseRouting` itself, so a session lookup in such middleware carries the route the request
    matched. Middleware placed ahead of `UseRouting`, and of `UsePathBase`, which in a
    `WebApplication` routes as well, sends `method` and no `route`.
  - A request no endpoint matches, a 404, or one whose path matches but whose method does not, a
    405, sends `method` and no `route`. Nothing of its path or query string is sent.
  - `MapGroup` prefixes and `[Area]`/`[Route]` prefixes are part of the pattern:
    `/api/shops/{shopId}/items/{id}`.
  - A conventionally routed action sends the route's template, such as
    `/{controller=Home}/{action=Index}/{id?}`, shared by every action it reaches; `controller` and
    `action` tell them apart.
  - A prefix that `app.Map("/admin", ...)` or `UsePathBase` strips into `PathBase` is not in any
    pattern, so the route lacks it. It is not added from the request, whose text is the client's.
- `method` is `HttpContext.Request.Method`.
- `action` is the action's method name, `GetAsync` here, as stack inspection names it, rather than
  MVC's action name, which drops the `Async` suffix.
- Values given to `SetContext` win over the request's, and the request's over what stack inspection
  finds.
- A statement sent in a request with no frame of your code on the stack still carries the request
  keys, without `file`.

The request is read through an `HttpContextAccessor` of the package's own. Every instance reads one
static `AsyncLocal`, which ASP.NET Core fills for each request once any `IHttpContextAccessor` is
registered, and which follows the request into async actions and minimal API handlers and onto the
thread EF Core resumes on after awaiting the database. An app that registers its own
`IHttpContextAccessor` implementation instead of `HttpContextAccessor` gets no request keys.

There is no registration of this package's own, so an app that also uses
`QueryDoctor.SqlCommenter.Dapper` registers the accessor once and both packages send `route` and
`method`.

This package compiles against ASP.NET Core but does not depend on it: the framework reference is
private, so the package declares no ASP.NET Core dependency. It looks up ASP.NET Core by name once,
and in a console app or worker, where it is not loadable, never loads it and runs on the plain .NET
runtime.

## Placement

- The comment goes before a trailing `;`. Postgres records a statement without a comment that
  follows its `;`.
- A statement that already ends in a comment is sent unchanged, since readers take only the last
  comment. A comment elsewhere, such as an optimizer hint or a `TagWith` line, stays and the tags are
  appended.
- When one command holds several statements, as a `SaveChanges` batch does, each statement gets the
  comment: Npgsql sends them one by one, and pg_stat_statements records each on its own. A command
  whose text holds a backslash in a quoted string, a `[`, or an Oracle `q'` literal gets the comment
  on its last statement only, since there a `;` cannot be told apart from one inside a literal.
- Values are percent-encoded with `Uri.EscapeDataString`, which also encodes `!*'()`; readers decode
  any percent-encoding.
- Errors during tagging never fail the query.

## Configuration

```csharp
options.UseSqlServer(connectionString).AddSqlCommenter(o =>
{
    o.Enabled = true;                  // Enable/disable (default: true)
    o.EnableStackInspection = true;    // Auto-detect caller info (default: true)
    o.MaxStackDepth = 100;             // Max stack frames to inspect (default: 100)
    o.IncludeFrameworkVersion = true;  // Include EF Core version (default: true)
});
```

## Explicit Context

For precise control, use `QueryTaggingContext.SetContext()` instead of stack inspection:

```csharp
using (QueryTaggingContext.SetContext(action: "GetUser", controller: "Users"))
{
    var user = await context.Users.FindAsync(id);
}
```

Explicit context always takes priority over stack inspection. `file` is then the line that called
`SetContext`, from `[CallerFilePath]` and `[CallerLineNumber]`, without a column, and `func_name` is
the method that called it, from `[CallerMemberName]` and that method's type.

## License

Apache-2.0
