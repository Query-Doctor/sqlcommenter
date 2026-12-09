using System.Net;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Shop;
using static QueryDoctor.SqlCommenter.EFCore.Tests.PostgresEndToEndTests;

namespace QueryDoctor.SqlCommenter.EFCore.Tests;

/// <summary>
/// Real requests through ASP.NET Core's router, with a middleware that queries on every request
/// as a session lookup does, and a handler that queries on the same DbContext. A statement
/// carries the pattern of the endpoint routing matched, or no route, and never the path.
/// </summary>
[Collection(Name)]
public sealed class RoutingEndToEndTests : IClassFixture<RoutingEndToEndTests.Apps>
{
    // The session lookup counts customers; the handler looks one up by id.
    private const string Session = "count(*)";
    private const string Handler = "WHERE";

    private readonly Apps _apps;

    public RoutingEndToEndTests(Apps apps)
    {
        _apps = apps;
        _apps.Sent?.Clear();
    }

    /// <summary>
    /// The two apps every test shares. EF Core builds a service provider per app, and fails a
    /// test run that has built more than twenty.
    /// </summary>
    public sealed class Apps : IAsyncLifetime
    {
        internal SentStatements Sent { get; private set; } = null!;

        /// <summary>Routing runs before the session middleware, as in a <c>WebApplication</c> that calls neither <c>UseRouting</c> nor <c>UsePathBase</c>.</summary>
        public WebApplication RouteFirst { get; private set; } = null!;

        /// <summary>The session middleware runs first, then <c>UsePathBase("/base")</c> and routing.</summary>
        public WebApplication SessionFirst { get; private set; } = null!;

        public async Task InitializeAsync()
        {
            if (Skipped) return;
            Sent = new SentStatements(ConnectionString.Value);
            RouteFirst = await StartAsync(Sent, routeFirst: true);
            SessionFirst = await StartAsync(Sent, routeFirst: false);
        }

        public async Task DisposeAsync()
        {
            if (RouteFirst is not null) await RouteFirst.DisposeAsync();
            if (SessionFirst is not null) await SessionFirst.DisposeAsync();
            Sent?.Dispose();
        }
    }

    private static async Task<WebApplication> StartAsync(SentStatements sent, bool routeFirst)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddHttpContextAccessor();
        builder.Services.AddDbContext<ShopContext>(options => options.UseNpgsql(sent.DataSource).AddSqlCommenter());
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

        app.MapGet("/items/{id}", (int id, ShopContext db) => HandlerQuery(db, id));
        app.MapGroup("/api").MapGroup("/shops/{shopId}").MapGet("/items/{id}",
            (int shopId, int id, ShopContext db) => HandlerQuery(db, id));
        app.Map("/mounted", mounted =>
        {
            mounted.UseRouting();
            mounted.UseEndpoints(endpoints => endpoints.MapGet("/things/{id}",
                (int id, ShopContext db) => HandlerQuery(db, id)));
        });
        app.MapControllers();
        app.MapControllerRoute("conventional", "legacy/{controller=Home}/{action=Index}/{id?}");
        await app.StartAsync();
        return app;
    }

    private static async Task SessionLookup(HttpContext context, RequestDelegate next)
    {
        await context.RequestServices.GetRequiredService<ShopContext>().Customers.CountAsync();
        await next(context);
    }

    internal static Task<string?> HandlerQuery(ShopContext db, int id) =>
        db.Customers.Where(c => c.Id == id).Select(c => c.Name).FirstOrDefaultAsync();

    private static async Task<HttpStatusCode> SendAsync(WebApplication app, HttpMethod method, string url)
    {
        using var response = await app.GetTestClient().SendAsync(new HttpRequestMessage(method, url));
        return response.StatusCode;
    }

    /// <summary>The request keys of the one statement sent with <paramref name="sql"/>.</summary>
    private Dictionary<string, string> RequestKeys(string sql)
    {
        var sent = _apps.Sent.Containing(sql);
        Assert.Single(sent);
        return ReadTags(sent[0].Text)
            .Where(tag => tag.Key is "route" or "method" or "controller" or "action")
            .ToDictionary();
    }

    [PostgresFact]
    public async Task ARequestNoRouteMatchesSendsTheMethodAndNothingOfItsUrl()
    {
        var app = _apps.RouteFirst;

        Assert.Equal(HttpStatusCode.NotFound, await SendAsync(app, HttpMethod.Get, "/reset-password/abc123?token=s3cret"));

        var session = _apps.Sent.Containing(Session);
        Assert.Single(session);
        Assert.DoesNotContain("abc123", session[0].Text);
        Assert.DoesNotContain("s3cret", session[0].Text);
        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET" }, RequestKeys(Session));
    }

    [PostgresFact]
    public async Task ARequestWhosePathMatchesButNotItsMethodSendsNoRoute()
    {
        var app = _apps.RouteFirst;

        Assert.Equal(HttpStatusCode.MethodNotAllowed, await SendAsync(app, HttpMethod.Delete, "/items/1"));

        Assert.Equal(new Dictionary<string, string> { ["method"] = "DELETE" }, RequestKeys(Session));
    }

    [PostgresFact]
    public async Task MiddlewareAfterRoutingSendsTheRouteTheRequestMatched()
    {
        var app = _apps.RouteFirst;

        Assert.Equal(HttpStatusCode.OK, await SendAsync(app, HttpMethod.Get, "/items/1"));

        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET", ["route"] = "/items/{id}" }, RequestKeys(Session));
        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET", ["route"] = "/items/{id}" }, RequestKeys(Handler));
    }

    [PostgresFact]
    public async Task MiddlewareBeforeRoutingSendsNoRouteAndTheHandlerOnTheSameContextSendsIts()
    {
        var app = _apps.SessionFirst;

        Assert.Equal(HttpStatusCode.OK, await SendAsync(app, HttpMethod.Get, "/items/1"));

        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET" }, RequestKeys(Session));
        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET", ["route"] = "/items/{id}" }, RequestKeys(Handler));
    }

    [PostgresFact]
    public async Task AGroupPrefixIsPartOfTheRoute()
    {
        var app = _apps.RouteFirst;

        Assert.Equal(HttpStatusCode.OK, await SendAsync(app, HttpMethod.Get, "/api/shops/3/items/1"));

        Assert.Equal(
            new Dictionary<string, string> { ["method"] = "GET", ["route"] = "/api/shops/{shopId}/items/{id}" },
            RequestKeys(Handler));
    }

    [PostgresFact]
    public async Task AnAreaPrefixIsPartOfTheRoute()
    {
        var app = _apps.RouteFirst;

        Assert.Equal(HttpStatusCode.OK, await SendAsync(app, HttpMethod.Get, "/Admin/orders/1"));

        Assert.Equal(
            new Dictionary<string, string>
            {
                ["method"] = "GET", ["route"] = "/Admin/orders/{id}", ["controller"] = "Orders", ["action"] = "GetAsync",
            },
            RequestKeys(Handler));
    }

    /// <summary>
    /// ASP.NET Core gives a conventionally routed action the route's template, shared by every
    /// action it reaches. It is a pattern, not the path; the controller and action tell them apart.
    /// </summary>
    [PostgresFact]
    public async Task AConventionallyRoutedActionSendsTheRouteTemplate()
    {
        var app = _apps.RouteFirst;

        Assert.Equal(HttpStatusCode.OK, await SendAsync(app, HttpMethod.Get, "/legacy/Reports/Show/1?token=s3cret"));

        Assert.Equal(
            new Dictionary<string, string>
            {
                ["method"] = "GET", ["route"] = "/legacy/{controller=Home}/{action=Index}/{id?}", ["controller"] = "Reports", ["action"] = "Show",
            },
            RequestKeys(Handler));
    }

    /// <summary>
    /// <c>app.Map("/mounted", ...)</c> and <c>UsePathBase("/base")</c> move their prefix into
    /// <c>PathBase</c>, which no pattern holds, so the route lacks it. The prefix is not prepended
    /// from the request, whose text is the client's.
    /// </summary>
    [PostgresFact]
    public async Task APathBasePrefixIsNotPartOfTheRoute()
    {
        var app = _apps.SessionFirst;

        Assert.Equal(HttpStatusCode.OK, await SendAsync(app, HttpMethod.Get, "/mounted/things/1"));
        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET", ["route"] = "/things/{id}" }, RequestKeys(Handler));

        _apps.Sent.Clear();
        Assert.Equal(HttpStatusCode.OK, await SendAsync(app, HttpMethod.Get, "/base/items/1"));
        Assert.Equal(new Dictionary<string, string> { ["method"] = "GET", ["route"] = "/items/{id}" }, RequestKeys(Handler));
    }
}

[Area("Admin")]
[Route("[area]/orders")]
public class OrdersController(ShopContext db) : ControllerBase
{
    [HttpGet("{id}")]
    public Task<string?> GetAsync(int id) => RoutingEndToEndTests.HandlerQuery(db, id);
}

public class ReportsController(ShopContext db) : ControllerBase
{
    public Task<string?> Show(int id) => RoutingEndToEndTests.HandlerQuery(db, id);
}
