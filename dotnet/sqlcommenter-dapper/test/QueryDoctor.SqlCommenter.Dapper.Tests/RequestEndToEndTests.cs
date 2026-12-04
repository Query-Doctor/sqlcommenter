using System.Net.Http.Json;
using Dapper;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Shop;
using static QueryDoctor.SqlCommenter.Dapper.Tests.PostgresEndToEndTests;

namespace QueryDoctor.SqlCommenter.Dapper.Tests;

/// <summary>
/// End to end through an ASP.NET Core app on a test server: statements sent while a request is
/// served carry its route pattern and method.
/// </summary>
[Collection(Name)]
public sealed class RequestEndToEndTests : IAsyncLifetime
{
    private readonly ITestOutputHelper _output;
    private WebApplication? _app;
    private HttpClient _client = null!;

    public RequestEndToEndTests(ITestOutputHelper output)
    {
        Assert.SkipWhen(Target is null, "SQLCOMMENTER_PG is not set");
        _output = output;
    }

    public async ValueTask InitializeAsync()
    {
        (_app, _client) = await StartAsync(builder => builder.Services.AddHttpContextAccessor());
        Reset();
    }

    public async ValueTask DisposeAsync()
    {
        if (_app is not null) await _app.DisposeAsync();
    }

    private static async Task<(WebApplication, HttpClient)> StartAsync(Action<WebApplicationBuilder> configure)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddControllers().AddApplicationPart(typeof(CustomersController).Assembly);
        configure(builder);

        var app = builder.Build();
        app.MapGet("/customers/{id}", (int id) => CustomerNamesAsync());
        app.MapPost("/shops/{shopId}/customers", (int shopId) => CustomerNamesAsync());
        app.MapControllers();
        await app.StartAsync();
        return (app, app.GetTestClient());
    }

    /// <summary>
    /// The handler's query, created after an await has moved it to another thread, so the
    /// request is read from the async context rather than the thread that began serving it.
    /// </summary>
    internal static async Task<int> CustomerNamesAsync()
    {
        await Task.Yield();
        await using var connection = new SqlCommenterConnection(new NpgsqlConnection(ConnectionString.Value));
        return (await OrderQueries.CustomerNamesAsync(connection)).Line;
    }

    [Fact]
    public async Task AHandlerSendsTheRoutePatternAndMethod()
    {
        var line = await _client.GetFromJsonAsync<int>("/customers/42", TestContext.Current.CancellationToken);

        var text = Recorded();
        _output.WriteLine("handler query stored: " + text);
        var tags = ReadTags(text);
        Assert.Equal(("/customers/{id}", "GET"), (tags["route"], tags["method"]));
        var (path, recordedLine) = CallSite(tags["file"]);
        Assert.EndsWith("/example/Shop/OrderQueries.cs", path);
        Assert.Equal(line, recordedLine);
        Assert.Equal("OrderQueries.CustomerNamesAsync", tags["func_name"]);
    }

    [Theory]
    [InlineData("/api/customers/7", "/api/customers/{id}")]
    [InlineData("/customer-count", "/customer-count")]
    public async Task AControllerAttributeRouteStartsWithASlash(string path, string route)
    {
        await _client.GetFromJsonAsync<int>(path, TestContext.Current.CancellationToken);

        var text = Recorded();
        _output.WriteLine("controller query stored: " + text);
        Assert.Equal((route, "GET"), (ReadTags(text)["route"], ReadTags(text)["method"]));
    }

    [Fact]
    public async Task OneCallSiteReachedFromTwoRoutesSendsEachRoute()
    {
        await _client.GetFromJsonAsync<int>("/customers/1", TestContext.Current.CancellationToken);
        var first = ReadTags(Recorded());
        // pg_stat_statements keeps the first text for a statement, so the second route needs a reset.
        Reset();
        var response = await _client.PostAsync("/shops/3/customers", null, TestContext.Current.CancellationToken);
        response.EnsureSuccessStatusCode();
        var second = ReadTags(Recorded());

        Assert.Equal(("/customers/{id}", "GET"), (first["route"], first["method"]));
        Assert.Equal(("/shops/{shopId}/customers", "POST"), (second["route"], second["method"]));
        Assert.Equal(first["file"], second["file"]);
    }

    [Fact]
    public async Task AQueryOutsideAnyRequestSendsNoRequestKeys()
    {
        var line = await CustomerNamesAsync();

        var tags = ReadTags(Recorded());
        Assert.Equal(line, CallSite(tags["file"]).Line);
        Assert.DoesNotContain("route", tags.Keys);
        Assert.DoesNotContain("method", tags.Keys);
    }

    [Fact]
    public async Task AnAppThatDoesNotRegisterTheAccessorSendsNoRequestKeys()
    {
        var (app, client) = await StartAsync(_ => { });
        await using (app)
        {
            await client.GetFromJsonAsync<int>("/customers/5", TestContext.Current.CancellationToken);
        }

        var tags = ReadTags(Recorded());
        Assert.Contains("file", tags.Keys);
        Assert.DoesNotContain("route", tags.Keys);
        Assert.DoesNotContain("method", tags.Keys);
    }

    private static void Reset()
    {
        using var connection = new NpgsqlConnection(ConnectionString.Value);
        connection.Execute("SELECT pg_stat_statements_reset()");
    }

    private static string Recorded()
    {
        using var connection = new NpgsqlConnection(ConnectionString.Value);
        var rows = connection.Query<string>(
            "SELECT query FROM pg_stat_statements WHERE query LIKE '%m_shop_names%' AND query NOT LIKE '%pg_stat_statements%'").ToList();
        Assert.True(rows.Count == 1, string.Join("\n", rows));
        return rows[0];
    }
}

[ApiController]
[Route("api/customers")]
public class CustomersController : ControllerBase
{
    [HttpGet("{id}")]
    public Task<int> GetAsync(int id) => RequestEndToEndTests.CustomerNamesAsync();

    /// <summary>A route that overrides the controller's prefix.</summary>
    [HttpGet("~/customer-count")]
    public Task<int> CountAsync() => RequestEndToEndTests.CustomerNamesAsync();
}
