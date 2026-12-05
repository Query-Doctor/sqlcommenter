using System.Net.Http.Json;
using Dapper;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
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
    private readonly Rendezvous _together = new(2);
    private readonly SentStatements _sent;
    private WebApplication? _app;
    private HttpClient _client = null!;

    public RequestEndToEndTests(ITestOutputHelper output)
    {
        Assert.SkipWhen(Target is null, "SQLCOMMENTER_PG is not set");
        _output = output;
        _sent = new SentStatements(ConnectionString.Value);
    }

    public async ValueTask InitializeAsync()
    {
        (_app, _client) = await StartAsync(_sent.DataSource, builder => builder.Services.AddHttpContextAccessor(), _together);
        Reset();
    }

    public async ValueTask DisposeAsync()
    {
        if (_app is not null) await _app.DisposeAsync();
        _sent?.Dispose();
    }

    private static async Task<(WebApplication, HttpClient)> StartAsync(
        NpgsqlDataSource dataSource, Action<WebApplicationBuilder> configure, Rendezvous? together = null)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddSingleton(dataSource);
        builder.Services.AddControllers().AddApplicationPart(typeof(CustomersController).Assembly);
        configure(builder);

        var app = builder.Build();
        app.MapGet("/customers/{id}", (int id, NpgsqlDataSource source) => CustomerNamesAsync(source));
        app.MapPost("/shops/{shopId}/customers", (int shopId, NpgsqlDataSource source) => CustomerNamesAsync(source));
        // Each request waits until the other has arrived, so both are in flight when they query.
        app.MapGet("/together/customers/{id}", async (int id, NpgsqlDataSource source) =>
        {
            await together!.ArriveAsync();
            return await CustomerNamesAsync(source);
        });
        app.MapPost("/together/shops/{shopId}", async (int shopId, NpgsqlDataSource source) =>
        {
            await together!.ArriveAsync();
            return await CustomerNamesAsync(source);
        });
        app.MapGet("/names/{id}", (int id, NpgsqlDataSource source) => NameAsync(source, id));
        app.MapPost("/names/{id}", (int id, NpgsqlDataSource source) => NameAsync(source, id));
        // An unbuffered query runs as it is enumerated: here by ASP.NET Core as it writes the
        // response, after the handler returned.
        app.MapGet("/customers", (NpgsqlDataSource source, HttpContext context) =>
        {
            var connection = new SqlCommenterConnection(source.CreateConnection());
            context.Response.RegisterForDisposeAsync(connection);
            return connection.Query<string>("SELECT name AS m_shop_names FROM sqlc_customer ORDER BY id", buffered: false);
        });
        app.MapControllers();
        await app.StartAsync();
        return (app, app.GetTestClient());
    }

    /// <summary>
    /// The handler's query, created after an await has moved it to another thread, so the
    /// request is read from the async context rather than the thread that began serving it.
    /// </summary>
    internal static async Task<int> CustomerNamesAsync(NpgsqlDataSource source)
    {
        await Task.Yield();
        await using var connection = new SqlCommenterConnection(source.CreateConnection());
        return (await OrderQueries.CustomerNamesAsync(connection)).Line;
    }

    /// <summary>One call site, reached from two routes.</summary>
    private static async Task<string> NameAsync(NpgsqlDataSource source, int id)
    {
        await using var connection = new SqlCommenterConnection(source.CreateConnection());
        return await connection.QuerySingleAsync<string>("SELECT name AS m_shop_names FROM sqlc_customer WHERE id = @id", new { id });
    }

    [Fact]
    public async Task AHandlerSendsTheRoutePatternAndMethod()
    {
        var line = await _client.GetFromJsonAsync<int>("/customers/42", TestContext.Current.CancellationToken);

        var text = Recorded();
        _output.WriteLine("handler query stored: " + text);
        var tags = ReadTags(text);
        Assert.Equal(("/customers/{id}", "GET"), (tags["route"], tags["method"]));
        AssertCallSite(tags, OrderQueries.SourceFile, line, "OrderQueries.CustomerNamesAsync");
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
        var line = await _client.GetFromJsonAsync<int>("/customers/1", TestContext.Current.CancellationToken);
        var first = ReadTags(Recorded());
        // pg_stat_statements keeps the first text for a statement, so the second route needs a reset.
        Reset();
        var response = await _client.PostAsync("/shops/3/customers", null, TestContext.Current.CancellationToken);
        response.EnsureSuccessStatusCode();
        var second = ReadTags(Recorded());

        Assert.Equal(("/customers/{id}", "GET"), (first["route"], first["method"]));
        Assert.Equal(("/shops/{shopId}/customers", "POST"), (second["route"], second["method"]));
        AssertCallSite(first, OrderQueries.SourceFile, line, "OrderQueries.CustomerNamesAsync");
        AssertCallSite(second, OrderQueries.SourceFile, line, "OrderQueries.CustomerNamesAsync");
    }

    [Fact]
    public async Task TwoConcurrentRequestsOnDifferentRoutesSendOnlyTheirOwnRoute()
    {
        var get = _client.GetFromJsonAsync<int>("/together/customers/1", TestContext.Current.CancellationToken);
        var post = _client.PostAsync("/together/shops/2", null, TestContext.Current.CancellationToken);
        await Task.WhenAll(get, post);
        (await post).EnsureSuccessStatusCode();

        // The same call site and SQL, so pg_stat_statements holds one text: read what was sent.
        var sent = _sent.Containing("m_shop_names").Select(s => ReadTags(s.Text)).ToList();
        Assert.Equal(
            [("/together/customers/{id}", "GET"), ("/together/shops/{shopId}", "POST")],
            sent.Select(tags => (tags["route"], tags["method"])).Order());
        Assert.All(sent, tags => AssertCallSite(tags, OrderQueries.SourceFile, get.Result, "OrderQueries.CustomerNamesAsync"));
    }

    [Fact]
    public async Task APreparedStatementReachedFromTwoRoutesIsPreparedOncePerRoute()
    {
        // One physical connection that prepares a text on its second use, shared by both routes.
        using var sent = new SentStatements(With(c => (c.MaxAutoPrepare, c.AutoPrepareMinUsages, c.MaxPoolSize) = (10, 2, 1)));
        var (app, client) = await StartAsync(sent.DataSource, builder => builder.Services.AddHttpContextAccessor());
        await using (app)
        {
            for (var i = 0; i < 2; i++)
            {
                Assert.Equal("a", await client.GetStringAsync("/names/1", TestContext.Current.CancellationToken));
                (await client.PostAsync("/names/2", null, TestContext.Current.CancellationToken)).EnsureSuccessStatusCode();
            }
        }

        await using var connection = await sent.DataSource.OpenConnectionAsync(TestContext.Current.CancellationToken);
        var prepared = connection.Query<string>(
            "SELECT statement FROM pg_prepared_statements WHERE statement LIKE '%m\\_shop\\_names%'").Select(ReadTags).ToList();
        Assert.Equal(
            [("/names/{id}", "GET"), ("/names/{id}", "POST")],
            prepared.Select(tags => (tags["route"], tags["method"])).Order());
    }

    [Fact]
    public async Task AQueryOutsideAnyRequestSendsNoRequestKeys()
    {
        var line = await CustomerNamesAsync(_sent.DataSource);

        var tags = ReadTags(Recorded());
        AssertCallSite(tags, OrderQueries.SourceFile, line, "OrderQueries.CustomerNamesAsync");
        Assert.DoesNotContain("route", tags.Keys);
        Assert.DoesNotContain("method", tags.Keys);
    }

    [Fact]
    public async Task AnAppThatDoesNotRegisterTheAccessorSendsNoRequestKeys()
    {
        var (app, client) = await StartAsync(_sent.DataSource, _ => { });
        await using (app)
        {
            await client.GetFromJsonAsync<int>("/customers/5", TestContext.Current.CancellationToken);
        }

        var tags = ReadTags(Recorded());
        Assert.Contains("file", tags.Keys);
        Assert.DoesNotContain("route", tags.Keys);
        Assert.DoesNotContain("method", tags.Keys);
    }

    [Fact]
    public async Task AQueryTheFrameworkRunsWithNoAppFrameSendsNoFile()
    {
        var names = await _client.GetFromJsonAsync<string[]>("/customers", TestContext.Current.CancellationToken);

        Assert.Equal(["a", "b"], names!);
        var text = Recorded();
        _output.WriteLine("query enumerated by ASP.NET Core stored: " + text);
        var tags = ReadTags(text);
        Assert.Equal(("/customers", "GET"), (tags["route"], tags["method"]));
        Assert.DoesNotContain("file", tags.Keys);
        Assert.DoesNotContain("func_name", tags.Keys);
    }

    private static string Recorded() => PostgresEndToEndTests.Recorded("m_shop_names");
}

/// <summary>Holds each arrival until <c>count</c> have arrived.</summary>
internal sealed class Rendezvous(int count)
{
    private readonly TaskCompletionSource _all = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private int _arrived;

    public Task ArriveAsync()
    {
        if (Interlocked.Increment(ref _arrived) == count) _all.SetResult();
        return _all.Task.WaitAsync(TimeSpan.FromSeconds(10));
    }
}

[ApiController]
[Route("api/customers")]
public class CustomersController(NpgsqlDataSource source) : ControllerBase
{
    [HttpGet("{id}")]
    public Task<int> GetAsync(int id) => RequestEndToEndTests.CustomerNamesAsync(source);

    /// <summary>A route that overrides the controller's prefix.</summary>
    [HttpGet("~/customer-count")]
    public Task<int> CountAsync() => RequestEndToEndTests.CustomerNamesAsync(source);
}
