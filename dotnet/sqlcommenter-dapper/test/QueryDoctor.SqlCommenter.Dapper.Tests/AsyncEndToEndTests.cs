using Dapper;
using Npgsql;
using static QueryDoctor.SqlCommenter.Dapper.Tests.PostgresEndToEndTests;

namespace QueryDoctor.SqlCommenter.Dapper.Tests;

/// <summary>
/// Statements sent after the app has awaited, or from a task or thread it started. Each connection
/// is unpooled, so Dapper's own await on opening it yields as well.
/// </summary>
[Collection(Name)]
public sealed class AsyncEndToEndTests
{
    private static readonly string Unpooled = Target is null ? "" : With(c => c.Pooling = false);

    public AsyncEndToEndTests()
    {
        Assert.SkipWhen(Target is null, "SQLCOMMENTER_PG is not set");
        Reset();
    }

    [Fact]
    public async Task AQueryAfterTheAppAwaitedTagsItsCallSite()
    {
        await using var connection = new SqlCommenterConnection(new NpgsqlConnection(Unpooled));
        await Task.Yield();
        await Task.Delay(1, TestContext.Current.CancellationToken);

        var line = Line() + 1;
        var names = await connection.QueryAsync<string>("SELECT name AS m_async FROM sqlc_customer ORDER BY id");

        Assert.Equal(["a", "b"], names);
        AssertCallSite(ReadTags(Recorded("m_async")), ThisFile(), line,
            "AsyncEndToEndTests.AQueryAfterTheAppAwaitedTagsItsCallSite");
    }

    [Fact]
    public async Task AnAsyncQueryOnATaskTheAppStartedTagsItsCallSite()
    {
        await using var connection = new SqlCommenterConnection(new NpgsqlConnection(Unpooled));

        var line = 0;
        var names = await Task.Run(async () =>
        {
            await Task.Yield();
            line = Line() + 1;
            return await connection.QueryAsync<string>("SELECT name AS m_async FROM sqlc_customer ORDER BY id");
        }, TestContext.Current.CancellationToken);

        Assert.Equal(["a", "b"], names);
        AssertCallSite(ReadTags(Recorded("m_async")), ThisFile(), line,
            "AsyncEndToEndTests.AnAsyncQueryOnATaskTheAppStartedTagsItsCallSite");
    }

    [Fact]
    public async Task ASyncQueryOnATaskTheAppStartedTagsItsCallSite()
    {
        await using var connection = new SqlCommenterConnection(new NpgsqlConnection(Unpooled));

        var line = Line() + 1;
        var names = await Task.Run(() => connection.Query<string>("SELECT name AS m_async FROM sqlc_customer ORDER BY id"), TestContext.Current.CancellationToken);

        Assert.Equal(["a", "b"], names);
        AssertCallSite(ReadTags(Recorded("m_async")), ThisFile(), line,
            "AsyncEndToEndTests.ASyncQueryOnATaskTheAppStartedTagsItsCallSite");
    }

    [Fact]
    public void AQueryOnAThreadTheAppStartedTagsItsCallSite()
    {
        using var connection = new SqlCommenterConnection(new NpgsqlConnection(Unpooled));
        IEnumerable<string>? names = null;

        var line = Line() + 1;
        var thread = new Thread(() => names = connection.Query<string>("SELECT name AS m_async FROM sqlc_customer ORDER BY id"));
        thread.Start();
        thread.Join();

        Assert.Equal(["a", "b"], names);
        AssertCallSite(ReadTags(Recorded("m_async")), ThisFile(), line,
            "AsyncEndToEndTests.AQueryOnAThreadTheAppStartedTagsItsCallSite");
    }
}
