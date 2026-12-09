using System.Data.Common;
using System.Reflection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;
using NSubstitute;

namespace QueryDoctor.SqlCommenter.EFCore.Tests;

public class RequestTagsTests
{
    [Fact]
    public void TheRouteIsTheMatchedPatternAndTheMethodTheRequests()
    {
        var request = AspNetCoreRequests.Read(Context("POST", "/customers/{id}"));

        Assert.Equal(new RequestInfo("/customers/{id}", "POST", null, null), request);
    }

    [Theory]
    [InlineData("api/customers/{id}", "/api/customers/{id}")]
    [InlineData("/customers/{id}", "/customers/{id}")]
    [InlineData("", "/")]
    public void TheRouteStartsWithASlashAsInEveryIntegration(string pattern, string route)
    {
        Assert.Equal(route, AspNetCoreRequests.Read(Context("GET", pattern))?.Route);
    }

    [Fact]
    public void WithoutAMatchedEndpointOnlyTheMethodIsKnown()
    {
        Assert.Equal(new RequestInfo(null, "GET", null, null), AspNetCoreRequests.Read(Context("GET", route: null)));
    }

    [Fact]
    public void AControllerActionNamesItsControllerAndMethod()
    {
        var action = new ControllerActionDescriptor
        {
            ControllerName = "Items",
            ActionName = "List",
            MethodInfo = typeof(ItemsController).GetMethod(nameof(ItemsController.ListAsync))!,
            ControllerTypeInfo = typeof(ItemsController).GetTypeInfo(),
        };

        var request = AspNetCoreRequests.Read(Context("GET", "api/items", action));

        Assert.Equal(new RequestInfo("/api/items", "GET", "Items", "ListAsync"), request);
    }

    [Fact]
    public void OutsideARequestThereIsNothing()
    {
        Assert.Null(AspNetCoreRequests.Read(null));
    }

    [Fact]
    public void AStatementInARequestCarriesItsRouteAndMethod()
    {
        var sql = InRequest(Context("GET", "/customers/{id}"), () => Execute(new SqlCommenterOptions { EnableStackInspection = false, IncludeFrameworkVersion = false }));

        Assert.Equal("SELECT 1 /*db_driver='efcore',method='GET',route='%2Fcustomers%2F%7Bid%7D'*/", sql);
    }

    /// <summary>
    /// An HttpContext made outside a server, as code that renders a view from a job does, has an
    /// empty method until something sets it.
    /// </summary>
    [Fact]
    public void EmptyValuesFromTheRequestOrSetContextAreLeftOut()
    {
        var sql = InRequest(new DefaultHttpContext(), () =>
        {
            using (QueryTaggingContext.SetContext(action: "", controller: null))
            {
                return Execute(new SqlCommenterOptions { EnableStackInspection = false, IncludeFrameworkVersion = false });
            }
        });

        Assert.Matches(@"^SELECT 1 /\*db_driver='efcore',file='[^']+',func_name='RequestTagsTests\.[^']+'\*/$", sql);
    }

    [Fact]
    public void AStatementOutsideARequestCarriesNoRequestKeys()
    {
        using (QueryTaggingContext.SetContext(action: "Test"))
        {
            var tags = Tags(Execute(new SqlCommenterOptions { EnableStackInspection = false, IncludeFrameworkVersion = false }));
            Assert.Equal(["action", "db_driver", "file", "func_name"], tags.Keys.Order());
        }
    }

    [Fact]
    public void SetContextWinsOverTheRequestsControllerAndAction()
    {
        var action = new ControllerActionDescriptor
        {
            ControllerName = "Items",
            MethodInfo = typeof(ItemsController).GetMethod(nameof(ItemsController.ListAsync))!,
        };
        var sql = InRequest(Context("GET", "api/items", action), () =>
        {
            using (QueryTaggingContext.SetContext(action: "Explicit", controller: "Mine"))
            {
                return Execute(new SqlCommenterOptions { EnableStackInspection = false, IncludeFrameworkVersion = false });
            }
        });

        var tags = Tags(sql);
        Assert.Equal(("Explicit", "Mine"), (tags["action"], tags["controller"]));
        Assert.Equal(("%2Fapi%2Fitems", "GET"), (tags["route"], tags["method"]));
    }

    [Fact]
    public async Task AnAsyncControllerActionIsFoundOnTheStack()
    {
        var sql = await new ItemsController().ListAsync();

        var tags = Tags(sql);
        Assert.Equal(("ListAsync", "Items"), (tags["action"], tags["controller"]));
        Assert.Equal("ItemsController.ListAsync", tags["func_name"]);
    }

    [Fact]
    public async Task TheRequestsControllerAndActionWinOverTheStacks()
    {
        var action = new ControllerActionDescriptor
        {
            ControllerName = "Orders",
            MethodInfo = typeof(ItemsController).GetMethod(nameof(ItemsController.Count))!,
        };
        var context = Context("DELETE", "api/orders", action);

        var sql = await InRequestAsync(context, () => new ItemsController().ListAsync());

        var tags = Tags(sql);
        Assert.Equal(("Count", "Orders", "DELETE"), (tags["action"], tags["controller"], tags["method"]));
    }

    private static string Execute(SqlCommenterOptions options)
    {
        var interceptor = new SqlCommenterInterceptor(options);
        var command = Substitute.For<DbCommand>();
        command.CommandText = "SELECT 1";
        interceptor.ReaderExecuting(command, null!, default);
        return command.CommandText;
    }

    private static T InRequest<T>(HttpContext context, Func<T> run)
    {
        var accessor = new HttpContextAccessor();
        accessor.HttpContext = context;
        try { return run(); }
        finally { accessor.HttpContext = null; }
    }

    private static async Task<T> InRequestAsync<T>(HttpContext context, Func<Task<T>> run)
    {
        var accessor = new HttpContextAccessor();
        accessor.HttpContext = context;
        try { return await run(); }
        finally { accessor.HttpContext = null; }
    }

    private static HttpContext Context(string method, string? route, params object[] metadata)
    {
        var context = new DefaultHttpContext();
        context.Request.Method = method;
        if (route is not null)
        {
            context.SetEndpoint(new RouteEndpoint(
                _ => Task.CompletedTask, RoutePatternFactory.Parse(route), 0, new EndpointMetadataCollection(metadata), route));
        }
        return context;
    }

    private static Dictionary<string, string> Tags(string sql)
    {
        var body = sql[(sql.LastIndexOf("/*", StringComparison.Ordinal) + 2)..sql.LastIndexOf("*/", StringComparison.Ordinal)];
        return body.Split(',').Select(pair => pair.Split('=', 2)).ToDictionary(p => p[0], p => p[1].Trim('\''));
    }
}

/// <summary>A controller whose async action issues a statement, found by stack inspection alone.</summary>
[NonController]
public class ItemsController
{
    [HttpGet]
    public async Task<string> ListAsync()
    {
        var interceptor = new SqlCommenterInterceptor(new SqlCommenterOptions { IncludeFrameworkVersion = false });
        var command = Substitute.For<DbCommand>();
        command.CommandText = "SELECT 1";
        // Resumes on another thread, in the state machine the compiler wrote for this method.
        await Task.Yield();
        // The first frame of app code on the stack is this action's MoveNext.
        interceptor.ReaderExecuting(command, null!, default);
        return command.CommandText;
    }

    [HttpGet]
    public int Count() => 0;
}
