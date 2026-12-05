using System.Net.Http.Json;
using System.Runtime.CompilerServices;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Shop;
using Xunit.Abstractions;
using static QueryDoctor.SqlCommenter.EFCore.Tests.PostgresEndToEndTests;

namespace QueryDoctor.SqlCommenter.EFCore.Tests;

/// <summary>
/// End to end through an ASP.NET Core app on a test server: statements sent while a request is
/// served carry its route and method, and the controller and action of a controller endpoint.
/// </summary>
[Collection(Name)]
public sealed class RequestEndToEndTests : IAsyncLifetime
{
    private static readonly Func<ShopContext, int, Task<string>> NameById =
        EF.CompileAsyncQuery((ShopContext db, int id) => db.Customers.Where(c => c.Id == id).Select(c => c.Name).Single());

    private readonly ITestOutputHelper _output;
    private readonly Rendezvous _together = new(2);
    private WebApplication? _app;
    private HttpClient _client = null!;
    private SentStatements _sent = null!;

    public RequestEndToEndTests(ITestOutputHelper output) => _output = output;

    public async Task InitializeAsync()
    {
        if (Target is null) return;
        // No pooling, so each request's open is a network round trip that EF Core awaits: the
        // statement is sent on another thread, after the handler's frames have left the stack.
        _sent = new SentStatements(Unpooled());
        (_app, _client) = await StartAsync(_sent.DataSource, registerAccessor: true, _together);
        Fresh();
    }

    private static async Task<(WebApplication, HttpClient)> StartAsync(
        Npgsql.NpgsqlDataSource dataSource, bool registerAccessor, Rendezvous? together = null)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddDbContext<ShopContext>(options => options.UseNpgsql(dataSource).AddSqlCommenter());
        if (registerAccessor) builder.Services.AddHttpContextAccessor();
        builder.Services.AddControllers().AddApplicationPart(typeof(CustomersController).Assembly);

        var app = builder.Build();
        app.MapGet("/customers/{id}", async (int id, ShopContext db) => (await CustomerQueries.NamesAsync(db)).Line);
        app.MapPost("/shops/{shopId}/customers", async (int shopId, ShopContext db) => (await CustomerQueries.NamesAsync(db)).Line);
        // Each request waits until the other has arrived, so both are in flight when they query.
        app.MapGet("/together/customers/{id}", async (int id, ShopContext db) =>
        {
            await together!.ArriveAsync();
            return (await CustomerQueries.NamesAsync(db)).Line;
        });
        app.MapPost("/together/shops/{shopId}", async (int shopId, ShopContext db) =>
        {
            await together!.ArriveAsync();
            return (await CustomerQueries.NamesAsync(db)).Line;
        });
        app.MapGet("/names/{id}", (int id, ShopContext db) => NameAsync(db, id));
        app.MapPost("/names/{id}", (int id, ShopContext db) => NameAsync(db, id));
        // ASP.NET Core enumerates the query as it writes the response, after the handler returned.
        app.MapGet("/customers", (ShopContext db) => db.Customers.OrderBy(c => c.Id).Select(c => c.Name).AsAsyncEnumerable());
        app.MapControllers();
        await app.StartAsync();
        return (app, app.GetTestClient());
    }

    /// <summary>One call site of a compiled query, reached from two routes.</summary>
    private static Task<string> NameAsync(ShopContext db, int id) => NameById(db, id);

    public async Task DisposeAsync()
    {
        if (_app is not null) await _app.DisposeAsync();
        _sent?.Dispose();
    }

    [PostgresFact]
    public async Task AMinimalApiHandlerSendsTheRoutePatternAndMethod()
    {
        var line = await _client.GetFromJsonAsync<int>("/customers/42");

        var text = Recorded("sqlc_ef_customer");
        _output.WriteLine("minimal API query stored: " + text);
        var tags = ReadTags(text);
        Assert.Equal("/customers/{id}", tags["route"]);
        Assert.Equal("GET", tags["method"]);
        AssertCallSite(tags, CustomerQueries.SourceFile, line, "CustomerQueries.NamesAsync");
        Assert.DoesNotContain("controller", tags.Keys);
    }

    [PostgresFact]
    public async Task OneCallSiteReachedFromTwoRoutesSendsEachRoute()
    {
        var line = await _client.GetFromJsonAsync<int>("/customers/1");
        var first = ReadTags(Recorded("sqlc_ef_customer"));
        // pg_stat_statements keeps the first text for a statement, so the second route needs a reset.
        Execute("SELECT pg_stat_statements_reset()");
        var response = await _client.PostAsync("/shops/3/customers", null);
        response.EnsureSuccessStatusCode();
        var second = ReadTags(Recorded("sqlc_ef_customer"));

        Assert.Equal(("/customers/{id}", "GET"), (first["route"], first["method"]));
        Assert.Equal(("/shops/{shopId}/customers", "POST"), (second["route"], second["method"]));
        AssertCallSite(first, CustomerQueries.SourceFile, line, "CustomerQueries.NamesAsync");
        AssertCallSite(second, CustomerQueries.SourceFile, line, "CustomerQueries.NamesAsync");
    }

    [PostgresFact]
    public async Task TwoConcurrentRequestsOnDifferentRoutesSendOnlyTheirOwnRoute()
    {
        var get = _client.GetFromJsonAsync<int>("/together/customers/1");
        var post = _client.PostAsync("/together/shops/2", null);
        await Task.WhenAll(get, post);
        (await post).EnsureSuccessStatusCode();

        // The same call site and SQL, so pg_stat_statements holds one text: read what was sent.
        var sent = _sent.Containing("sqlc_ef_customer").Select(s => ReadTags(s.Text)).ToList();
        Assert.Equal(
            [("/together/customers/{id}", "GET"), ("/together/shops/{shopId}", "POST")],
            sent.Select(tags => (tags["route"], tags["method"])).Order());
        Assert.All(sent, tags => AssertCallSite(tags, CustomerQueries.SourceFile, get.Result, "CustomerQueries.NamesAsync"));
    }

    [PostgresFact]
    public async Task APreparedStatementReachedFromTwoRoutesIsPreparedOncePerRoute()
    {
        // One physical connection that prepares a text on its second use, shared by both routes.
        using var sent = new SentStatements(With(c => (c.MaxAutoPrepare, c.AutoPrepareMinUsages, c.MaxPoolSize) = (10, 2, 1)));
        var (app, client) = await StartAsync(sent.DataSource, registerAccessor: true);
        await using (app)
        {
            for (var i = 0; i < 2; i++)
            {
                Assert.Equal("a", await client.GetStringAsync("/names/1"));
                (await client.PostAsync("/names/2", null)).EnsureSuccessStatusCode();
            }
        }

        await using var connection = sent.DataSource.OpenConnection();
        var prepared = StatementReuseEndToEndTests.Prepared(connection).Select(ReadTags).ToList();
        Assert.Equal(
            [("/names/{id}", "GET"), ("/names/{id}", "POST")],
            prepared.Select(tags => (tags["route"], tags["method"])).Order());
    }

    [PostgresFact]
    public async Task AnAsyncControllerActionSendsItsControllerAndAction()
    {
        var line = await _client.GetFromJsonAsync<int>("/api/customers/2");

        var text = Recorded("sqlc_ef_customer");
        _output.WriteLine("controller action query stored: " + text);
        var tags = ReadTags(text);
        Assert.Equal("/api/customers/{id}", tags["route"]);
        Assert.Equal("GET", tags["method"]);
        Assert.Equal(("Customers", "GetAsync"), (tags["controller"], tags["action"]));
        Assert.Equal((CustomersController.SourceFile, line), CallSite(tags["file"]));
        Assert.Equal("CustomersController.GetAsync", tags["func_name"]);
    }

    [PostgresFact]
    public async Task AnAppThatDoesNotRegisterTheAccessorSendsNoRequestKeys()
    {
        var (app, client) = await StartAsync(_sent.DataSource, registerAccessor: false);
        await using (app)
        {
            await client.GetFromJsonAsync<int>("/customers/5");
        }

        var tags = ReadTags(Recorded("sqlc_ef_customer"));
        Assert.Contains("file", tags.Keys);
        Assert.DoesNotContain("route", tags.Keys);
        Assert.DoesNotContain("method", tags.Keys);
    }

    [PostgresFact]
    public async Task AQueryOutsideAnyRequestSendsNoRequestKeys()
    {
        await using var db = _app!.Services.CreateAsyncScope();
        var (_, line) = await CustomerQueries.NamesAsync(db.ServiceProvider.GetRequiredService<ShopContext>());

        var tags = ReadTags(Recorded("sqlc_ef_customer"));
        AssertCallSite(tags, CustomerQueries.SourceFile, line, "CustomerQueries.NamesAsync");
        Assert.DoesNotContain("route", tags.Keys);
        Assert.DoesNotContain("method", tags.Keys);
    }

    [PostgresFact]
    public async Task AQueryTheFrameworkRunsWithNoAppFrameSendsNoFile()
    {
        var names = await _client.GetFromJsonAsync<string[]>("/customers");

        Assert.Equal(["a", "b"], names);
        var text = Recorded("sqlc_ef_customer");
        _output.WriteLine("query enumerated by ASP.NET Core stored: " + text);
        var tags = ReadTags(text);
        Assert.Equal(("/customers", "GET"), (tags["route"], tags["method"]));
        Assert.DoesNotContain("file", tags.Keys);
        Assert.DoesNotContain("func_name", tags.Keys);
    }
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
public class CustomersController(ShopContext db) : ControllerBase
{
    internal static string SourceFile => ThisFile();

    /// <returns>The line that queried.</returns>
    [HttpGet("{id}")]
    public async Task<int> GetAsync(int id)
    {
        var line = Line() + 1;
        await db.Customers.Where(c => c.Id == id).Select(c => c.Name).ToListAsync();
        return line;
    }

    private static int Line([CallerLineNumber] int line = 0) => line;

    private static string ThisFile([CallerFilePath] string file = "") => file;
}
