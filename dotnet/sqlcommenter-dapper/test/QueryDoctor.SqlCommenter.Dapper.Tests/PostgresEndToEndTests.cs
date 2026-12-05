using System.Data;
using System.Runtime.CompilerServices;
using Dapper;
using Npgsql;
using Shop;

namespace QueryDoctor.SqlCommenter.Dapper.Tests;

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
    private readonly SqlCommenterConnection _connection;

    public PostgresEndToEndTests(ITestOutputHelper output)
    {
        Assert.SkipWhen(Skipped, "SQLCOMMENTER_PG is not set");
        _output = output;
        _connection = new SqlCommenterConnection(new NpgsqlConnection(ConnectionString.Value));
        _connection.Open();
        // pg_stat_statements keeps one text per queryid, and comments don't change the queryid,
        // so without a reset an earlier test's text could stand in for this one's.
        _connection.Inner.Execute("SELECT pg_stat_statements_reset()");
    }

    public void Dispose() => _connection?.Dispose();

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
        using var connection = new NpgsqlConnection(connectionString);
        connection.Execute("""
            DROP TABLE IF EXISTS sqlc_customer;
            CREATE TABLE sqlc_customer (id int PRIMARY KEY, name text NOT NULL);
            INSERT INTO sqlc_customer VALUES (1, 'a'), (2, 'b');
            CREATE OR REPLACE PROCEDURE sqlc_touch() LANGUAGE sql AS 'SELECT 1';
            """);
        return connectionString;
    }

    [Fact]
    public void AQueryTagsItsCallSite()
    {
        var line = Line() + 1;
        var names = _connection.Query<string>("SELECT name AS m_plain FROM sqlc_customer WHERE id = @id", new { id = 1 });

        Assert.Equal(["a"], names);
        var tags = ReadTags(Recorded("m_plain"));
        Assert.Equal((ThisFile(), line), CallSite(tags["file"]));
        Assert.Equal("PostgresEndToEndTests.AQueryTagsItsCallSite", tags["func_name"]);
        Assert.Equal("dapper", tags["db_driver"]);
    }

    [Fact]
    public async Task AnAsyncQueryThatOpensTheConnectionTagsItsCallSite()
    {
        // No pooling, so the open is a real network round trip and Dapper's await on it yields:
        // the command executes on another thread, after the app's frames have left the stack.
        var unpooled = new NpgsqlConnectionStringBuilder(ConnectionString.Value) { Pooling = false }.ConnectionString;
        await using var closed = new SqlCommenterConnection(new NpgsqlConnection(unpooled));

        var line = Line() + 1;
        var count = await closed.ExecuteScalarAsync<long>("SELECT count(*) AS m_async_closed FROM sqlc_customer");

        Assert.Equal(2, count);
        var tags = ReadTags(Recorded("m_async_closed"));
        Assert.Equal((ThisFile(), line), CallSite(tags["file"]));
        Assert.Equal("PostgresEndToEndTests.AnAsyncQueryThatOpensTheConnectionTagsItsCallSite", tags["func_name"]);
    }

    // No lazy-loading test: Dapper maps rows to plain objects and never loads a relation itself.

    [Fact]
    public void AnUnbufferedQueryNamesTheLoopThatReadsIt()
    {
        // Dapper's deferred case: an unbuffered query runs when it is first enumerated.
        var rows = _connection.Query<int>("SELECT id AS m_unbuffered FROM sqlc_customer ORDER BY id", buffered: false);
        var ids = new List<int>();
        var line = Line() + 1;
        foreach (var id in rows) ids.Add(id);

        Assert.Equal([1, 2], ids);
        var text = Recorded("m_unbuffered");
        _output.WriteLine("unbuffered query stored: " + text);
        Assert.Equal((ThisFile(), line), CallSite(ReadTags(text)["file"]));
    }

    [Fact]
    public async Task AppCodeInAnotherAssemblyIsTheCallSite()
    {
        var (names, line) = await OrderQueries.CustomerNamesAsync(_connection);

        Assert.Equal(["a", "b"], names);
        var tags = ReadTags(Recorded("m_shop_names"));
        var (path, recordedLine) = CallSite(tags["file"]);
        Assert.EndsWith("/example/Shop/OrderQueries.cs", path);
        Assert.Equal(line, recordedLine);
        Assert.Equal("OrderQueries.CustomerNamesAsync", tags["func_name"]);
        _output.WriteLine("app file tag: " + tags["file"]);
    }

    [Fact]
    public void AnExecuteInATransactionTagsItsCallSite()
    {
        using var transaction = _connection.BeginTransaction();
        var line = Line() + 1;
        var updated = _connection.Execute("UPDATE sqlc_customer SET name = name WHERE id = @id", new { id = 2 }, transaction);
        transaction.Rollback();

        Assert.Equal(1, updated);
        var tags = ReadTags(Recorded("UPDATE sqlc_customer"));
        Assert.Equal((ThisFile(), line), CallSite(tags["file"]));
    }

    [Fact]
    public void AnArrayParameterStaysOneArray()
    {
        var names = _connection.Query<string>(
            "SELECT name AS m_any FROM sqlc_customer WHERE id = ANY(@ids) ORDER BY id", new { ids = new[] { 1, 2 } });

        Assert.Equal(["a", "b"], names);
        var text = Recorded("m_any");
        Assert.Contains("ANY($1)", text);
        Assert.Contains("file", ReadTags(text).Keys);
    }

    [Fact]
    public void ATrailingSemicolonStaysLast()
    {
        var line = Line() + 1;
        _connection.Query<int>("SELECT 1 AS m_semicolon;");

        var text = Recorded("m_semicolon");
        Assert.Contains("m_semicolon/*", text);
        AssertCallSite(ReadTags(text), ThisFile(), line, "PostgresEndToEndTests.ATrailingSemicolonStaysLast");
    }

    [Fact]
    public void AStatementThatAlreadyEndsInACommentIsSentUnchanged()
    {
        _connection.Query<int>("SELECT 1 AS m_own_comment /*mine='1'*/");

        Assert.Equal(new Dictionary<string, string> { ["mine"] = "1" }, ReadTags(Recorded("m_own_comment")));
    }

    [Fact]
    public void AStoredProcedureIsCalledByItsNameAlone()
    {
        _connection.Execute("sqlc_touch", commandType: CommandType.StoredProcedure);

        Assert.DoesNotContain("/*", Recorded("sqlc_touch"));
    }

    [Fact]
    public void InSeveralStatementsOnlyTheLastIsTagged()
    {
        // Two shapes: pg_stat_statements ignores column aliases, so two `SELECT n AS x` share an entry.
        using (var grid = _connection.QueryMultiple("SELECT 1 AS m_first; SELECT count(*) AS m_second FROM sqlc_customer"))
        {
            Assert.Equal(1, grid.ReadSingle<int>());
            Assert.Equal(2, grid.ReadSingle<long>());
        }

        // Npgsql sends each statement separately, and the comment follows the last one.
        Assert.DoesNotContain("/*", Recorded("m_first"));
        Assert.Contains("file", ReadTags(Recorded("m_second")).Keys);
    }

    [Fact]
    public void AQuoteInTheCommentDoesNotUpsetNamedParameters()
    {
        var comment = Comments.Serialize([new("file", "/srv/it's/@b :b $1 ?.cs:1")]);
        using var command = new NpgsqlCommand($"SELECT @a AS m_quote, @b AS w {comment}", (NpgsqlConnection)_connection.Inner);
        command.Parameters.AddWithValue("a", 5);
        command.Parameters.AddWithValue("b", 6);

        using var reader = command.ExecuteReader();
        Assert.True(reader.Read());
        Assert.Equal((5, 6), (reader.GetInt32(0), reader.GetInt32(1)));
    }

    /// <summary>The one text pg_stat_statements holds that contains <paramref name="like"/>.</summary>
    internal static string Recorded(string like)
    {
        using var connection = new NpgsqlConnection(ConnectionString.Value);
        var rows = connection.Query<string>(
            "SELECT query FROM pg_stat_statements WHERE query LIKE @like AND query NOT LIKE '%pg_stat_statements%'",
            new { like = "%" + like + "%" }).ToList();
        Assert.True(rows.Count == 1, string.Join("\n", rows));
        return rows[0];
    }

    /// <summary>Empties pg_stat_statements, which keeps one text per statement whatever its comment.</summary>
    internal static void Reset()
    {
        using var connection = new NpgsqlConnection(ConnectionString.Value);
        connection.Execute("SELECT pg_stat_statements_reset()");
    }

    /// <summary>The connection string, changed by <paramref name="change"/>.</summary>
    internal static string With(Action<NpgsqlConnectionStringBuilder> change)
    {
        var builder = new NpgsqlConnectionStringBuilder(ConnectionString.Value);
        change(builder);
        return builder.ConnectionString;
    }

    /// <summary>Query Doctor's reading of a trailing SQLCommenter comment (core/src/sql/analyzer.ts).</summary>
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
        var match = System.Text.RegularExpressions.Regex.Match(first, @":(\d+)(?::\d+)?$");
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
