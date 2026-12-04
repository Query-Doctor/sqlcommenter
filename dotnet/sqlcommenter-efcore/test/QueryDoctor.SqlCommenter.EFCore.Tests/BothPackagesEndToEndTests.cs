using System.Net.Http.Json;
using Dapper;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using QueryDoctor.SqlCommenter.Dapper;
using Shop;
using static QueryDoctor.SqlCommenter.EFCore.Tests.PostgresEndToEndTests;

namespace QueryDoctor.SqlCommenter.EFCore.Tests;

/// <summary>
/// An app that queries through EF Core and through Dapper, with both packages' namespaces
/// imported: registering IHttpContextAccessor once gives both packages the request.
/// </summary>
[Collection(Name)]
public sealed class BothPackagesEndToEndTests : IAsyncLifetime
{
    private readonly Xunit.Abstractions.ITestOutputHelper _output;
    private WebApplication? _app;

    public BothPackagesEndToEndTests(Xunit.Abstractions.ITestOutputHelper output) => _output = output;

    public async Task InitializeAsync()
    {
        if (Target is null) return;
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<ShopContext>(options => options.UseNpgsql(ConnectionString.Value).AddSqlCommenter());
        builder.Services.AddHttpContextAccessor();

        _app = builder.Build();
        _app.MapGet("/shops/{shopId}/report", async (int shopId, ShopContext db) =>
        {
            await db.Customers.Select(c => c.Name).ToListAsync();
            await using var connection = new SqlCommenterConnection(new NpgsqlConnection(ConnectionString.Value));
            return await connection.ExecuteScalarAsync<long>("SELECT count(*) AS m_both_dapper FROM sqlc_ef_customer");
        });
        await _app.StartAsync();
        Execute("SELECT pg_stat_statements_reset()");
    }

    public async Task DisposeAsync()
    {
        if (_app is not null) await _app.DisposeAsync();
    }

    [PostgresFact]
    public async Task OneRegistrationGivesBothPackagesTheRequest()
    {
        await _app!.GetTestClient().GetFromJsonAsync<long>("/shops/4/report");

        var efCore = Recorded("FROM sqlc_ef_customer AS s");
        var dapper = Recorded("m_both_dapper");
        _output.WriteLine("EF Core stored: " + efCore);
        _output.WriteLine("Dapper stored: " + dapper);
        foreach (var (driver, text) in new[] { ("efcore", efCore), ("dapper", dapper) })
        {
            var tags = ReadTags(text);
            Assert.Equal((driver, "/shops/{shopId}/report", "GET"), (tags["db_driver"], tags["route"], tags["method"]));
        }
    }
}
