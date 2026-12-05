using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Npgsql;
using Shop;
using static QueryDoctor.SqlCommenter.EFCore.Tests.PostgresEndToEndTests;

namespace QueryDoctor.SqlCommenter.EFCore.Tests;

/// <summary>
/// One SQL text sent from several call sites, and the things that reuse a statement or a
/// connection across call sites: compiled queries, prepared statements, the connection pool and
/// the DbContext pool. Each call site's text is read from what Npgsql sent.
/// </summary>
[Collection(Name)]
public sealed class StatementReuseEndToEndTests
{
    private static readonly Func<ShopContext, int, Task<string>> NameById =
        EF.CompileAsyncQuery((ShopContext db, int id) => db.Customers.Where(c => c.Id == id).Select(c => c.Name).Single());

    public StatementReuseEndToEndTests()
    {
        if (Target is not null) Fresh();
    }

    [PostgresFact]
    public async Task TwoCallSitesOfOneStatementEachSendTheirOwnTags()
    {
        using var sent = new SentStatements(ConnectionString.Value);
        await using var db = Context(sent.DataSource);

        var first = Line() + 1;
        await db.Customers.Where(c => c.Id == 1).Select(c => c.Name).ToListAsync();
        var second = Line() + 1;
        await db.Customers.Where(c => c.Id == 1).Select(c => c.Name).ToListAsync();

        const string method = "StatementReuseEndToEndTests.TwoCallSitesOfOneStatementEachSendTheirOwnTags";
        var texts = sent.Containing("sqlc_ef_customer");
        Assert.Equal(2, texts.Count);
        AssertCallSite(ReadTags(texts[0].Text), ThisFile(), first, method);
        AssertCallSite(ReadTags(texts[1].Text), ThisFile(), second, method);
        // pg_stat_statements keeps the first text it records for a statement (SPEC.md, section 3),
        // so the second call site never reaches it.
        AssertCallSite(ReadTags(Recorded("sqlc_ef_customer")), ThisFile(), first, method);
    }

    [PostgresFact]
    public async Task ACompiledQueryPreparedFromTwoCallSitesKeepsTwoStatements()
    {
        // Npgsql prepares a text on its second use; one physical connection, so both reach it.
        using var sent = new SentStatements(With(c => (c.MaxAutoPrepare, c.AutoPrepareMinUsages, c.MaxPoolSize) = (10, 2, 1)));
        await using var db = Context(sent.DataSource);
        await db.Database.OpenConnectionAsync();

        var first = 0;
        var second = 0;
        for (var i = 0; i < 2; i++)
        {
            first = Line() + 1;
            Assert.Equal("a", await NameById(db, 1));
            second = Line() + 1;
            Assert.Equal("b", await NameById(db, 2));
        }

        const string method = "StatementReuseEndToEndTests.ACompiledQueryPreparedFromTwoCallSitesKeepsTwoStatements";
        var texts = sent.Containing("sqlc_ef_customer");
        Assert.Equal([first, second, first, second], texts.Select(t => CallSite(ReadTags(t.Text)["file"]).Line));
        var prepared = Prepared((NpgsqlConnection)db.Database.GetDbConnection());
        Assert.Equal(2, prepared.Count);
        AssertCallSite(ReadTags(prepared[0]), ThisFile(), first, method);
        AssertCallSite(ReadTags(prepared[1]), ThisFile(), second, method);
    }

    [PostgresFact]
    public async Task APooledConnectionReusedByTwoCallSitesSendsEachOnesTags()
    {
        using var sent = new SentStatements(With(c => c.MaxPoolSize = 1));

        await using (var db = Context(sent.DataSource))
        {
            var listLine = Line() + 1;
            await db.Customers.OrderBy(c => c.Id).Select(c => c.Name).ToListAsync();
            AssertCallSite(ReadTags(Recorded("ORDER BY s.id")), ThisFile(), listLine,
                "StatementReuseEndToEndTests.APooledConnectionReusedByTwoCallSitesSendsEachOnesTags");
        }
        await using (var db = Context(sent.DataSource))
        {
            var countLine = Line() + 1;
            await db.Customers.CountAsync();
            AssertCallSite(ReadTags(Recorded("SELECT count(*)")), ThisFile(), countLine,
                "StatementReuseEndToEndTests.APooledConnectionReusedByTwoCallSitesSendsEachOnesTags");
        }

        Assert.Single(sent.Containing("sqlc_ef_customer").Select(s => s.Connector).Distinct());
    }

    [PostgresFact]
    public async Task APooledDbContextReusedByTwoCallSitesSendsEachOnesTags()
    {
        // Unpooled connections, so every async open yields and the caller seen as it began is used.
        var options = new DbContextOptionsBuilder<ShopContext>().UseNpgsql(Unpooled());
        options.AddSqlCommenter();
        var factory = new PooledDbContextFactory<ShopContext>(options.Options);
        const string method = "StatementReuseEndToEndTests.APooledDbContextReusedByTwoCallSitesSendsEachOnesTags";

        ShopContext first;
        int saveLine;
        await using (first = await factory.CreateDbContextAsync())
        {
            first.Customers.Add(new Customer { Name = "added" });
            saveLine = Line() + 1;
            await first.SaveChangesAsync();
        }
        int listLine;
        await using (var second = await factory.CreateDbContextAsync())
        {
            Assert.Same(first, second);
            listLine = Line() + 1;
            await second.Customers.OrderBy(c => c.Id).Select(c => c.Name).ToListAsync();
        }

        AssertCallSite(ReadTags(Recorded("INSERT INTO sqlc_ef_customer")), ThisFile(), saveLine, method);
        AssertCallSite(ReadTags(Recorded("ORDER BY s.id")), ThisFile(), listLine, method);
    }

    /// <summary>The statements prepared on <paramref name="connection"/>, which only that session can see.</summary>
    internal static List<string> Prepared(NpgsqlConnection connection)
    {
        using var command = new NpgsqlCommand(
            "SELECT statement FROM pg_prepared_statements WHERE statement LIKE '%sqlc_ef_customer%' ORDER BY prepare_time",
            connection);
        using var reader = command.ExecuteReader();
        var statements = new List<string>();
        while (reader.Read()) statements.Add(reader.GetString(0));
        return statements;
    }
}
