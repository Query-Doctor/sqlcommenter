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
| `action` | The calling method, when its class name ends in `Controller`, or the value given to `SetContext` | `GetUser` |
| `controller` | That class name without the suffix, or the value given to `SetContext` | `Users` |
| `db_driver` | Always `efcore` | `efcore` |
| `file` | Path, line and column of the code that issued the statement | `/srv/app/Orders/OrderQueries.cs:42:22` |
| `framework` | EF Core version | `efcore:8.0` |
| `func_name` | `SimpleClassName.Method` of that code | `OrderQueries.ListAsync` |
| `method` | HTTP method, from an `[HttpGet]`-style attribute on the calling method | `GET` |

Stack inspection finds `action`, `controller` and `method` only when the first frame of your code is
a synchronous method of the controller. In an async method the frame belongs to a compiler-generated
type, so they are left out; `SetContext` sets the first two.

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

## Placement

- The comment goes before a trailing `;`. Postgres records a statement without a comment that
  follows its `;`.
- A statement that already ends in a comment is sent unchanged, since readers take only the last
  comment. A comment elsewhere, such as an optimizer hint or a `TagWith` line, stays and the tags are
  appended.
- When one command holds several statements, as a `SaveChanges` batch can, Npgsql sends them one by
  one and only the last carries the comment.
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
