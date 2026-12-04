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
    private readonly ITestOutputHelper _output;
    private WebApplication? _app;
    private HttpClient _client = null!;

    public RequestEndToEndTests(ITestOutputHelper output) => _output = output;

    public async Task InitializeAsync()
    {
        if (Target is null) return;
        (_app, _client) = await StartAsync(registerAccessor: true);
        Execute("SELECT pg_stat_statements_reset()");
    }

    private static async Task<(WebApplication, HttpClient)> StartAsync(bool registerAccessor)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        // No pooling, so each request's open is a network round trip that EF Core awaits: the
        // statement is sent on another thread, after the handler's frames have left the stack.
        builder.Services.AddDbContext<ShopContext>(options => options.UseNpgsql(Unpooled()).AddSqlCommenter());
        if (registerAccessor) builder.Services.AddHttpContextAccessor();
        builder.Services.AddControllers().AddApplicationPart(typeof(CustomersController).Assembly);

        var app = builder.Build();
        app.MapGet("/customers/{id}", async (int id, ShopContext db) => (await CustomerQueries.NamesAsync(db)).Line);
        app.MapPost("/shops/{shopId}/customers", async (int shopId, ShopContext db) => (await CustomerQueries.NamesAsync(db)).Line);
        app.MapControllers();
        await app.StartAsync();
        return (app, app.GetTestClient());
    }

    public async Task DisposeAsync()
    {
        if (_app is not null) await _app.DisposeAsync();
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
        var (path, recordedLine) = CallSite(tags["file"]);
        Assert.EndsWith("/example/Shop/CustomerQueries.cs", path);
        Assert.Equal(line, recordedLine);
        Assert.Equal("CustomerQueries.NamesAsync", tags["func_name"]);
        Assert.DoesNotContain("controller", tags.Keys);
    }

    [PostgresFact]
    public async Task OneCallSiteReachedFromTwoRoutesSendsEachRoute()
    {
        await _client.GetFromJsonAsync<int>("/customers/1");
        var first = ReadTags(Recorded("sqlc_ef_customer"));
        // pg_stat_statements keeps the first text for a statement, so the second route needs a reset.
        Execute("SELECT pg_stat_statements_reset()");
        var response = await _client.PostAsync("/shops/3/customers", null);
        response.EnsureSuccessStatusCode();
        var second = ReadTags(Recorded("sqlc_ef_customer"));

        Assert.Equal(("/customers/{id}", "GET"), (first["route"], first["method"]));
        Assert.Equal(("/shops/{shopId}/customers", "POST"), (second["route"], second["method"]));
        Assert.Equal(first["file"], second["file"]);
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
        var (app, client) = await StartAsync(registerAccessor: false);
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
        Assert.Equal(line, CallSite(tags["file"]).Line);
        Assert.DoesNotContain("route", tags.Keys);
        Assert.DoesNotContain("method", tags.Keys);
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
