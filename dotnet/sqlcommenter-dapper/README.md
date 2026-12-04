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

Commands you create on `connection.Inner` are not tagged, and the wrapper does not offer
`DbBatch` (`CanCreateBatch` is false).

## Versions

Builds for .NET 8 and later and depends on nothing but the runtime. Tested on .NET 10 and 11 with
Dapper 2.1.1 and 2.1.100 and Npgsql 11, against Postgres 17.

## Tests

```shell
dotnet test --project test/QueryDoctor.SqlCommenter.Dapper.Tests
dotnet test --project test/QueryDoctor.SqlCommenter.Dapper.Tests -p:TestTargetFramework=net11.0 -p:DapperVersion=2.1.1
```

The end-to-end tests need a Postgres with `pg_stat_statements` loaded, named in
`SQLCOMMENTER_PG` as `user:password@host:port/db`; without it they are skipped.
