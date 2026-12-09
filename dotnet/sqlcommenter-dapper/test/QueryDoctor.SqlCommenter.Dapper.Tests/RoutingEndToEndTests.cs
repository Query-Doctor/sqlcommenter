using System.Net;
using Dapper;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using static QueryDoctor.SqlCommenter.Dapper.Tests.PostgresEndToEndTests;

namespace QueryDoctor.SqlCommenter.Dapper.Tests;

/// <summary>
/// Real requests through ASP.NET Core's router, with a middleware that queries on every request
/// as a session lookup does, and a handler that queries on the same connection. A statement
/// carries the pattern of the endpoint routing matched, or no route, and never the path.
/// </summary>
[Collection(Name)]
public sealed class RoutingEndToEndTests : IDisposable
{
    private const string Session = "SELECT 1 AS m_session";
    private const string Handler = "SELECT 1 AS m_handler";

    private readonly SentStatements _sent;

    public RoutingEndToEndTests()
    {
        Assert.SkipWhen(Skipped, "SQLCOMMENTER_PG is not set");
        _sent = new SentStatements(ConnectionString.Value);
    }

    public void Dispose() => _sent?.Dispose();

    /// <param name="routeFirst">
    /// Whether routing runs before the session middleware, as it does in a <c>WebApplication</c>
    /// that calls neither <c>UseRouting</c> nor <c>UsePathBase</c>. Otherwise the session
    /// middleware runs first, and <c>UsePathBase("/base")</c> before routing.
    /// </param>
    private async Task<WebApplication> StartAsync(bool routeFirst = true)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddHttpContextAccessor();
        // One connection per request, shared by the middleware and the handler.
        builder.Services.AddScoped(_ => new SqlCommenterConnection(_sent.DataSource.CreateConnection()));
        builder.Services.AddControllers().AddApplicationPart(typeof(RoutingEndToEndTests).Assembly);

        var app = builder.Build();
        // With neither UseRouting nor UsePathBase below, the WebApplication routes ahead of this.
        app.Use(SessionLookup);
        if (!routeFirst)
        {
            // In a WebApplication, UsePathBase routes the request as well.
            app.UsePathBase("/base");
            app.UseRouting();
        }

        app.MapGet("/items/{id}", (int id, SqlCommenterConnection connection) => HandlerQuery(connection));
        app.MapGroup("/api").MapGroup("/shops/{shopId}").MapGet("/items/{id}",
            (int shopId, int id, SqlCommenterConnection connection) => HandlerQuery(connection));
        app.Map("/mounted", mounted =>
        {
            mounted.UseRouting();
            mounted.UseEndpoints(endpoints => endpoints.MapGet("/things/{id}",
                (int id, SqlCommenterConnection connection) => HandlerQuery(connection)));
        });
        app.MapControllers();
        app.MapControllerRoute("conventional", "legacy/{controller=Home}/{action=Index}/{id?}");
        await app.StartAsync();
        return app;
    }

    private static async Task SessionLookup(HttpContext context, RequestDelegate next)
    {
        var connection = context.RequestServices.GetRequiredService<SqlCommenterConnection>();
        await connection.ExecuteScalarAsync<int>(Session);
        await next(context);
    }

    internal static Task<int> HandlerQuery(SqlCommenterConnection connection) => connection.ExecuteScalarAsync<int>(Handler);

    private async Task<HttpStatusCode> SendAsync(WebApplication app, HttpMethod method, string url)
    {
        using var response = await app.GetTestClient().SendAsync(new HttpRequestMessage(method, url), TestContext.Current.CancellationToken);
        return response.StatusCode;
    }

    /// <summary>The request keys of the one statement sent with <paramref name="sql"/>.</summary>
    private Dictionary<string, string> RequestKeys(string sql)
    {
        var sent = _sent.Containing(sql);
        Assert.Single(sent);
        return ReadTags(sent[0].Text).Where(tag => tag.Key is "route" or "method").ToDictionary();
    }

    [Fact]
    public async Task ARequestNoRouteMatchesSendsTheMethodAndNothingOfItsUrl()
    {
        await using var app = await StartAsync();

        Assert.Equal(HttpStatusCode.NotFound, await SendAsync(app, HttpMethod.Get, "/reset-password/abc123?token=s3cret"));

        var session = _sent.Containing(Session);
        Assert.Single(session);
        Assert.DoesNotContain("abc123", session[0].Text);
        Assert.DoesNotContain("s3cret", session[0].Text);
        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET" }, RequestKeys(Session));
    }

    [Fact]
    public async Task ARequestWhosePathMatchesButNotItsMethodSendsNoRoute()
    {
        await using var app = await StartAsync();

        Assert.Equal(HttpStatusCode.MethodNotAllowed, await SendAsync(app, HttpMethod.Delete, "/items/5"));

        Assert.Equal(new Dictionary<string, string> { ["method"] = "DELETE" }, RequestKeys(Session));
    }

    [Fact]
    public async Task MiddlewareAfterRoutingSendsTheRouteTheRequestMatched()
    {
        await using var app = await StartAsync(routeFirst: true);

        Assert.Equal(HttpStatusCode.OK, await SendAsync(app, HttpMethod.Get, "/items/5"));

        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET", ["route"] = "/items/{id}" }, RequestKeys(Session));
        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET", ["route"] = "/items/{id}" }, RequestKeys(Handler));
    }

    [Fact]
    public async Task MiddlewareBeforeRoutingSendsNoRouteAndTheHandlerOnTheSameConnectionSendsIts()
    {
        await using var app = await StartAsync(routeFirst: false);

        Assert.Equal(HttpStatusCode.OK, await SendAsync(app, HttpMethod.Get, "/items/5"));

        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET" }, RequestKeys(Session));
        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET", ["route"] = "/items/{id}" }, RequestKeys(Handler));
    }

    [Theory]
    [InlineData("/api/shops/3/items/5", "/api/shops/{shopId}/items/{id}")]
    [InlineData("/Admin/orders/5", "/Admin/orders/{id}")]
    public async Task AGroupOrAreaPrefixIsPartOfTheRoute(string url, string route)
    {
        await using var app = await StartAsync();

        Assert.Equal(HttpStatusCode.OK, await SendAsync(app, HttpMethod.Get, url));

        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET", ["route"] = route }, RequestKeys(Handler));
    }

    /// <summary>
    /// ASP.NET Core gives a conventionally routed action the route's template, shared by every
    /// action it reaches. It is a pattern, not the path.
    /// </summary>
    [Fact]
    public async Task AConventionallyRoutedActionSendsTheRouteTemplate()
    {
        await using var app = await StartAsync();

        Assert.Equal(HttpStatusCode.OK, await SendAsync(app, HttpMethod.Get, "/legacy/Reports/Show/5?token=s3cret"));

        Assert.Equal(
            new Dictionary<string, string> { ["method"] = "GET", ["route"] = "/legacy/{controller=Home}/{action=Index}/{id?}" },
            RequestKeys(Handler));
    }

    /// <summary>
    /// <c>app.Map("/mounted", ...)</c> and <c>UsePathBase("/base")</c> move their prefix into
    /// <c>PathBase</c>, which no pattern holds, so the route lacks it. The prefix is not prepended
    /// from the request, whose text is the client's.
    /// </summary>
    [Theory]
    [InlineData("/mounted/things/5", "/things/{id}")]
    [InlineData("/base/items/5", "/items/{id}")]
    public async Task APathBasePrefixIsNotPartOfTheRoute(string url, string route)
    {
        await using var app = await StartAsync(routeFirst: false);

        Assert.Equal(HttpStatusCode.OK, await SendAsync(app, HttpMethod.Get, url));

        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET", ["route"] = route }, RequestKeys(Handler));
    }
}

[Area("Admin")]
[Route("[area]/orders")]
public class OrdersController(SqlCommenterConnection connection) : ControllerBase
{
    [HttpGet("{id}")]
    public Task<int> GetAsync(int id) => RoutingEndToEndTests.HandlerQuery(connection);
}

public class ReportsController(SqlCommenterConnection connection) : ControllerBase
{
    public Task<int> Show(int id) => RoutingEndToEndTests.HandlerQuery(connection);
}
