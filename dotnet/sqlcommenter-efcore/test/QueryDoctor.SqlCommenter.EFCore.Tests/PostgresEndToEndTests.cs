using System.Runtime.CompilerServices;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Shop;
using Xunit.Abstractions;

namespace QueryDoctor.SqlCommenter.EFCore.Tests;

/// <summary>Runs only when SQLCOMMENTER_PG names a Postgres with pg_stat_statements loaded.</summary>
public sealed class PostgresFactAttribute : FactAttribute
{
    public PostgresFactAttribute()
    {
        if (PostgresEndToEndTests.Skipped) Skip = "SQLCOMMENTER_PG is not set";
    }
}

/// <summary>
/// End to end: the comment reaches Postgres and Query Doctor reads the call site from it.
///
/// Needs a Postgres with pg_stat_statements loaded. Set SQLCOMMENTER_PG to
/// <c>user:password@host:port/db</c>; without it these tests are skipped, unless
/// SQLCOMMENTER_REQUIRE_PG is set, and then they fail.
/// </summary>
[Collection(Name)]
public sealed class PostgresEndToEndTests : IDisposable
{
    /// <summary>The tests that read pg_stat_statements, which must not run alongside each other.</summary>
    internal const string Name = "pg_stat_statements";

    internal static readonly string? Target = Environment.GetEnvironmentVariable("SQLCOMMENTER_PG");

    /// <summary>
    /// Set in CI, so that a missing database fails these tests instead of skipping them, and a
    /// green run means they ran.
    /// </summary>
    internal static readonly bool Required = Environment.GetEnvironmentVariable("SQLCOMMENTER_REQUIRE_PG") is { Length: > 0 } and not "0";

    internal static bool Skipped => Target is null && !Required;
    internal static readonly Lazy<string> ConnectionString = new(CreateSchema);

    private readonly ITestOutputHelper _output;
    private readonly ShopContext _db;

    public PostgresEndToEndTests(ITestOutputHelper output)
    {
        _output = output;
        if (Skipped)
        {
            _db = null!;
            return;
        }
        _db = Context(ConnectionString.Value);
        Fresh();
    }

    /// <summary>
    /// Puts back the two customers, and empties pg_stat_statements: it keeps one text per
    /// queryid, and comments don't change the queryid, so an earlier test's text could stand in
    /// for this one's.
    /// </summary>
    internal static void Fresh() => Execute("""
        DELETE FROM sqlc_ef_customer WHERE id > 2;
        UPDATE sqlc_ef_customer SET name = CASE id WHEN 1 THEN 'a' ELSE 'b' END;
        SELECT pg_stat_statements_reset();
        """);

    public void Dispose() => _db?.Dispose();

    internal static ShopContext Context(string connectionString)
    {
        var options = new DbContextOptionsBuilder<ShopContext>().UseNpgsql(connectionString);
        options.AddSqlCommenter();
        return new ShopContext(options.Options);
    }

    internal static ShopContext Context(System.Data.Common.DbDataSource dataSource)
    {
        var options = new DbContextOptionsBuilder<ShopContext>().UseNpgsql(dataSource);
        options.AddSqlCommenter();
        return new ShopContext(options.Options);
    }

    /// <summary>The connection string, changed by <paramref name="change"/>.</summary>
    internal static string With(Action<NpgsqlConnectionStringBuilder> change)
    {
        var builder = new NpgsqlConnectionStringBuilder(ConnectionString.Value);
        change(builder);
        return builder.ConnectionString;
    }

    private static string CreateSchema()
    {
        if (Target is null) throw new InvalidOperationException("SQLCOMMENTER_REQUIRE_PG is set, and SQLCOMMENTER_PG names no Postgres");
        var url = new Uri("postgresql://" + Target);
        var userInfo = url.UserInfo.Split(':', 2);
        var connectionString = new NpgsqlConnectionStringBuilder
        {
            Host = url.Host,
            Port = url.Port > 0 ? url.Port : 5432,
            Database = url.AbsolutePath.TrimStart('/'),
            Username = Uri.UnescapeDataString(userInfo[0]),
            Password = userInfo.Length > 1 ? Uri.UnescapeDataString(userInfo[1]) : null,
        }.ConnectionString;
        Execute(connectionString, """
            DROP TABLE IF EXISTS sqlc_ef_customer, sqlc_ef_order;
            CREATE TABLE sqlc_ef_customer (id serial PRIMARY KEY, name text NOT NULL);
            INSERT INTO sqlc_ef_customer (name) VALUES ('a'), ('b');
            CREATE TABLE sqlc_ef_order (id serial PRIMARY KEY, customer_id int NOT NULL, total int NOT NULL);
            INSERT INTO sqlc_ef_order (customer_id, total) VALUES (1, 10), (1, 20), (2, 30);
            """);
        return connectionString;
    }

    [PostgresFact]
    public async Task AnAsyncLinqQueryTagsItsCallSite()
    {
        var line = Line() + 1;
        var names = await _db.Customers.Where(c => c.Id == 1).Select(c => c.Name).ToListAsync();

        Assert.Equal(["a"], names);
        var text = Recorded("sqlc_ef_customer");
        _output.WriteLine("async LINQ query stored: " + text);
        var tags = ReadTags(text);
        Assert.Equal((ThisFile(), line), CallSite(tags["file"]));
        Assert.Matches(@":\d+:\d+$", tags["file"]);
        Assert.Equal("PostgresEndToEndTests.AnAsyncLinqQueryTagsItsCallSite", tags["func_name"]);
        Assert.Equal("efcore", tags["db_driver"]);
    }

    [PostgresFact]
    public async Task AnAsyncQueryThatOpensTheConnectionTagsItsCallSite()
    {
        // No pooling, so the open is a real network round trip and EF Core's await on it yields:
        // the command is created and executed on another thread, after the app's frames have
        // left the stack.
        await using var db = Context(Unpooled());

        var line = Line() + 1;
        var names = await db.Customers.Where(c => c.Id == 2).Select(c => c.Name).ToListAsync();

        Assert.Equal(["b"], names);
        var text = Recorded("sqlc_ef_customer");
        _output.WriteLine("async query on an opening connection stored: " + text);
        var tags = ReadTags(text);
        Assert.Equal((ThisFile(), line), CallSite(tags["file"]));
        Assert.Equal("PostgresEndToEndTests.AnAsyncQueryThatOpensTheConnectionTagsItsCallSite", tags["func_name"]);
    }

    [PostgresFact]
    public async Task SaveChangesOnAConnectionThatOpensTagsItsCallSite()
    {
        await using var db = Context(Unpooled());
        db.Customers.Add(new Customer { Name = "d" });

        var line = Line() + 1;
        await db.SaveChangesAsync();

        var tags = ReadTags(Recorded("INSERT INTO sqlc_ef_customer"));
        Assert.Equal((ThisFile(), line), CallSite(tags["file"]));
        Assert.Equal("PostgresEndToEndTests.SaveChangesOnAConnectionThatOpensTagsItsCallSite", tags["func_name"]);
    }

    [PostgresFact]
    public void ASyncLinqQueryTagsItsCallSite()
    {
        var line = Line() + 1;
        var names = _db.Customers.OrderBy(c => c.Id).Select(c => c.Name).ToList();

        Assert.Equal(["a", "b"], names);
        var tags = ReadTags(Recorded("sqlc_ef_customer"));
        Assert.Equal((ThisFile(), line), CallSite(tags["file"]));
        Assert.Equal("PostgresEndToEndTests.ASyncLinqQueryTagsItsCallSite", tags["func_name"]);
    }

    [PostgresFact]
    public async Task AnAsyncAggregateTagsItsCallSite()
    {
        var line = Line() + 1;
        var count = await _db.Customers.CountAsync(c => c.Name != "");

        Assert.Equal(2, count);
        var tags = ReadTags(Recorded("sqlc_ef_customer"));
        Assert.Equal((ThisFile(), line), CallSite(tags["file"]));
        Assert.Equal("PostgresEndToEndTests.AnAsyncAggregateTagsItsCallSite", tags["func_name"]);
    }

    [PostgresFact]
    public async Task AnInsertFromSaveChangesTagsItsCallSite()
    {
        _db.Customers.Add(new Customer { Name = "c" });
        var line = Line() + 1;
        await _db.SaveChangesAsync();

        var text = Recorded("INSERT INTO sqlc_ef_customer");
        _output.WriteLine("SaveChanges insert stored: " + text);
        var tags = ReadTags(text);
        Assert.Equal((ThisFile(), line), CallSite(tags["file"]));
        Assert.Equal("PostgresEndToEndTests.AnInsertFromSaveChangesTagsItsCallSite", tags["func_name"]);
    }

    [PostgresFact]
    public async Task AQueryInALambdaIsNamedAfterTheMethodHoldingIt()
    {
        var line = Line() + 1;
        Func<Task<List<string>>> names = () => _db.Customers.Where(c => c.Name != "").Select(c => c.Name).ToListAsync();

        Assert.Equal(2, (await names()).Count);
        var tags = ReadTags(Recorded("sqlc_ef_customer"));
        Assert.Equal((ThisFile(), line), CallSite(tags["file"]));
        Assert.Equal("PostgresEndToEndTests.AQueryInALambdaIsNamedAfterTheMethodHoldingIt", tags["func_name"]);
    }

    [PostgresFact]
    public async Task AQueryCarryingATagWithCommentIsTagged()
    {
        var line = Line() + 1;
        var names = await _db.Customers.TagWith("list /* all */ customers").Select(c => c.Name).ToListAsync();

        Assert.Equal(2, names.Count);
        var text = Recorded("sqlc_ef_customer");
        _output.WriteLine("TagWith query stored: " + text);
        Assert.StartsWith("-- list /* all */ customers", text);
        var tags = ReadTags(text);
        Assert.Equal((ThisFile(), line), CallSite(tags["file"]));
        Assert.Equal("PostgresEndToEndTests.AQueryCarryingATagWithCommentIsTagged", tags["func_name"]);
    }

    [PostgresFact]
    public async Task RawSqlEndingInASemicolonKeepsTheComment()
    {
        var line = Line() + 1;
        var updated = await _db.Database.ExecuteSqlRawAsync("UPDATE sqlc_ef_customer SET name = name WHERE id = {0};", 2);

        Assert.Equal(1, updated);
        var text = Recorded("UPDATE sqlc_ef_customer");
        _output.WriteLine("raw SQL stored: " + text);
        var tags = ReadTags(text);
        Assert.Equal((ThisFile(), line), CallSite(tags["file"]));
        Assert.Equal("PostgresEndToEndTests.RawSqlEndingInASemicolonKeepsTheComment", tags["func_name"]);
    }

    [PostgresFact]
    public async Task RawSqlAlreadyEndingInACommentIsSentUnchanged()
    {
        await _db.Database.ExecuteSqlRawAsync("UPDATE sqlc_ef_customer SET name = name WHERE id = {0} /*mine='1'*/;", 2);

        Assert.Equal(new Dictionary<string, string> { ["mine"] = "1" }, ReadTags(Recorded("UPDATE sqlc_ef_customer")));
    }

    [PostgresFact]
    public async Task AppCodeInAnotherAssemblyIsTheCallSite()
    {
        var (names, line) = await CustomerQueries.NamesAsync(_db);

        Assert.Equal(["a", "b"], names);
        var tags = ReadTags(Recorded("sqlc_ef_customer"));
        var (path, recordedLine) = CallSite(tags["file"]);
        Assert.EndsWith("/example/Shop/CustomerQueries.cs", path);
        Assert.Equal(line, recordedLine);
        Assert.Equal("CustomerQueries.NamesAsync", tags["func_name"]);
        _output.WriteLine("app file tag: " + tags["file"]);
    }

    internal static string Unpooled() =>
        new NpgsqlConnectionStringBuilder(ConnectionString.Value) { Pooling = false }.ConnectionString;

    internal static void Execute(string sql) => Execute(ConnectionString.Value, sql);

    private static void Execute(string connectionString, string sql)
    {
        using var connection = new NpgsqlConnection(connectionString);
        connection.Open();
        using var command = new NpgsqlCommand(sql, connection);
        command.ExecuteNonQuery();
    }

    internal static string Recorded(string like)
    {
        using var connection = new NpgsqlConnection(ConnectionString.Value);
        connection.Open();
        using var command = new NpgsqlCommand(
            "SELECT query FROM pg_stat_statements WHERE query LIKE @like AND query NOT LIKE '%pg_stat_statements%'",
            connection);
        command.Parameters.AddWithValue("like", "%" + like + "%");
        var rows = new List<string>();
        using (var reader = command.ExecuteReader())
        {
            while (reader.Read()) rows.Add(reader.GetString(0));
        }
        Assert.True(rows.Count == 1, string.Join("\n", rows));
        return rows[0];
    }

    /// <summary>Query Doctor's reading of a trailing SQLCommenter comment (SPEC.md, section 3).</summary>
    internal static Dictionary<string, string> ReadTags(string queryText)
    {
        var end = queryText.TrimEnd().TrimEnd(';').TrimEnd();
        Assert.EndsWith("*/", end);
        var body = end[(end.LastIndexOf("/*", StringComparison.Ordinal) + 2)..^2].Trim();
        return body.Split(',')
            .Select(pair => pair.Split('=', 2))
            .ToDictionary(pair => Decode(pair[0]), pair => Decode(pair[1].Trim('\'')));

        static string Decode(string text) => Uri.UnescapeDataString(text.Replace("\\'", "'"));
    }

    /// <summary>Query Doctor's <c>callerPath</c>, plus the line it strips off.</summary>
    internal static (string Path, int Line) CallSite(string fileTag)
    {
        var first = fileTag.Split(';')[0].Trim();
        var match = Regex.Match(first, @":(\d+)(?::\d+)?$");
        Assert.True(match.Success, fileTag);
        return (first[..match.Index], int.Parse(match.Groups[1].Value));
    }

    /// <summary>Asserts the call site Query Doctor reads from <paramref name="tags"/>: path, line and function.</summary>
    internal static void AssertCallSite(Dictionary<string, string> tags, string file, int line, string funcName)
    {
        Assert.Equal((file, line), CallSite(tags["file"]));
        Assert.Equal(funcName, tags["func_name"]);
    }

    internal static int Line([CallerLineNumber] int line = 0) => line;

    internal static string ThisFile([CallerFilePath] string file = "") => file;
}
