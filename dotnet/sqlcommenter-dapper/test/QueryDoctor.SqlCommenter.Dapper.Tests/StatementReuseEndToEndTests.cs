using Dapper;
using Npgsql;
using static QueryDoctor.SqlCommenter.Dapper.Tests.PostgresEndToEndTests;

namespace QueryDoctor.SqlCommenter.Dapper.Tests;

/// <summary>
/// One SQL text sent from several call sites, and the things that reuse a statement or a
/// connection across call sites: prepared statements and the connection pool. Each call site's
/// text is read from what Npgsql sent.
/// </summary>
[Collection(Name)]
public sealed class StatementReuseEndToEndTests
{
    private const string Sql = "SELECT name AS m_reuse FROM sqlc_customer WHERE id = @id";

    public StatementReuseEndToEndTests()
    {
        Assert.SkipWhen(Target is null, "SQLCOMMENTER_PG is not set");
        Reset();
    }

    [Fact]
    public void TwoCallSitesOfOneStatementEachSendTheirOwnTags()
    {
        using var sent = new SentStatements(ConnectionString.Value);
        using var connection = new SqlCommenterConnection(sent.DataSource.CreateConnection());

        var first = Line() + 1;
        connection.QuerySingle<string>(Sql, new { id = 1 });
        var second = Line() + 1;
        connection.QuerySingle<string>(Sql, new { id = 1 });

        const string method = "StatementReuseEndToEndTests.TwoCallSitesOfOneStatementEachSendTheirOwnTags";
        var texts = sent.Containing("m_reuse");
        Assert.Equal(2, texts.Count);
        AssertCallSite(ReadTags(texts[0].Text), ThisFile(), first, method);
        AssertCallSite(ReadTags(texts[1].Text), ThisFile(), second, method);
        // pg_stat_statements keeps the first text it records for a statement (SPEC.md, section 3),
        // so the second call site never reaches it.
        AssertCallSite(ReadTags(Recorded("m_reuse")), ThisFile(), first, method);
    }

    [Fact]
    public void AStatementPreparedFromTwoCallSitesKeepsTwoStatements()
    {
        // Npgsql prepares a text on its second use; one open connection, so both reach it.
        using var sent = new SentStatements(With(c => (c.MaxAutoPrepare, c.AutoPrepareMinUsages) = (10, 2)));
        using var connection = new SqlCommenterConnection(sent.DataSource.CreateConnection());
        connection.Open();

        var first = 0;
        var second = 0;
        for (var i = 0; i < 2; i++)
        {
            first = Line() + 1;
            Assert.Equal("a", connection.QuerySingle<string>(Sql, new { id = 1 }));
            second = Line() + 1;
            Assert.Equal("b", connection.QuerySingle<string>(Sql, new { id = 2 }));
        }

        const string method = "StatementReuseEndToEndTests.AStatementPreparedFromTwoCallSitesKeepsTwoStatements";
        Assert.Equal([first, second, first, second], sent.Containing("m_reuse").Select(s => CallSite(ReadTags(s.Text)["file"]).Line));
        var prepared = Prepared((NpgsqlConnection)connection.Inner);
        Assert.Equal(2, prepared.Count);
        AssertCallSite(ReadTags(prepared[0]), ThisFile(), first, method);
        AssertCallSite(ReadTags(prepared[1]), ThisFile(), second, method);
    }

    [Fact]
    public async Task APooledConnectionReusedByTwoCallSitesSendsEachOnesTags()
    {
        using var sent = new SentStatements(With(c => c.MaxPoolSize = 1));
        const string method = "StatementReuseEndToEndTests.APooledConnectionReusedByTwoCallSitesSendsEachOnesTags";

        await using (var connection = new SqlCommenterConnection(sent.DataSource.CreateConnection()))
        {
            var line = Line() + 1;
            await connection.QuerySingleAsync<string>(Sql, new { id = 1 });
            AssertCallSite(ReadTags(Recorded("m_reuse")), ThisFile(), line, method);
        }
        await using (var connection = new SqlCommenterConnection(sent.DataSource.CreateConnection()))
        {
            var line = Line() + 1;
            await connection.ExecuteScalarAsync<long>("SELECT count(*) AS m_reuse_count FROM sqlc_customer");
            AssertCallSite(ReadTags(Recorded("m_reuse_count")), ThisFile(), line, method);
        }

        Assert.Single(sent.Containing("m_reuse").Select(s => s.Connector).Distinct());
    }

    /// <summary>The statements prepared on <paramref name="connection"/>, which only that session can see.</summary>
    internal static List<string> Prepared(NpgsqlConnection connection) =>
        connection.Query<string>(
            "SELECT statement FROM pg_prepared_statements WHERE statement LIKE '%m\\_reuse%' ORDER BY prepare_time").ToList();
}
