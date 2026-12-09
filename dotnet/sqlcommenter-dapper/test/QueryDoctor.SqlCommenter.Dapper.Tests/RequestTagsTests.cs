using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;

namespace QueryDoctor.SqlCommenter.Dapper.Tests;

public class RequestTagsTests
{
    [Fact]
    public void TheRouteIsTheMatchedPatternAndTheMethodTheRequests()
    {
        Assert.Equal(new RequestInfo("/orders/{id}", "PUT"), AspNetCoreRequests.Read(Context("PUT", "/orders/{id}")));
    }

    [Theory]
    [InlineData("api/orders/{id}", "/api/orders/{id}")]
    [InlineData("/orders/{id}", "/orders/{id}")]
    [InlineData("", "/")]
    public void TheRouteStartsWithASlashAsInEveryIntegration(string pattern, string route)
    {
        Assert.Equal(route, AspNetCoreRequests.Read(Context("GET", pattern))?.Route);
    }

    [Fact]
    public void WithoutAMatchedEndpointOnlyTheMethodIsKnown()
    {
        Assert.Equal(new RequestInfo(null, "GET"), AspNetCoreRequests.Read(Context("GET", route: null)));
    }

    [Fact]
    public void OutsideARequestThereIsNothing()
    {
        Assert.Null(AspNetCoreRequests.Read(null));
    }

    [Fact]
    public void AStatementInARequestCarriesItsRouteAndMethodBesideItsCallSite()
    {
        var accessor = new HttpContextAccessor();
        accessor.HttpContext = Context("GET", "/orders/{id}");
        string comment;
        try { comment = SqlCommenterConnection.Tag(); }
        finally { accessor.HttpContext = null; }

        Assert.Matches(
            @"^/\*db_driver='dapper',file='[^']+',func_name='RequestTagsTests.AStatementInARequestCarriesItsRouteAndMethodBesideItsCallSite',method='GET',route='%2Forders%2F%7Bid%7D'\*/$",
            comment);
    }

    /// <summary>
    /// An HttpContext made outside a server, as code that renders a view from a job does, has an
    /// empty method until something sets it.
    /// </summary>
    [Fact]
    public void AnEmptyMethodIsLeftOut()
    {
        var accessor = new HttpContextAccessor();
        accessor.HttpContext = new DefaultHttpContext();
        string comment;
        try { comment = SqlCommenterConnection.Tag(); }
        finally { accessor.HttpContext = null; }

        Assert.Matches(@"^/\*db_driver='dapper',file='[^']+',func_name='RequestTagsTests.AnEmptyMethodIsLeftOut'\*/$", comment);
    }

    [Fact]
    public void AStatementOutsideARequestCarriesNoRequestKeys()
    {
        Assert.Matches(@"^/\*db_driver='dapper',file='[^']+',func_name='[^']+'\*/$", SqlCommenterConnection.Tag());
    }

    private static HttpContext Context(string method, string? route)
    {
        var context = new DefaultHttpContext();
        context.Request.Method = method;
        if (route is not null)
        {
            context.SetEndpoint(new RouteEndpoint(
                _ => Task.CompletedTask, RoutePatternFactory.Parse(route), 0, EndpointMetadataCollection.Empty, route));
        }
        return context;
    }
}
