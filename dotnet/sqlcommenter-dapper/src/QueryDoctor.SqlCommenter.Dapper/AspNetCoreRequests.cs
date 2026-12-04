using System.Runtime.CompilerServices;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;

namespace QueryDoctor.SqlCommenter.Dapper;

/// <summary>Reads the request ASP.NET Core is serving. The only code here that names ASP.NET Core types.</summary>
internal static class AspNetCoreRequests
{
    // Every HttpContextAccessor reads the same static AsyncLocal, which ASP.NET Core fills for each
    // request once the app registers IHttpContextAccessor. It follows the request across awaits.
    private static readonly HttpContextAccessor Accessor = new();

    // Not inlined: compiling the caller must not load ASP.NET Core.
    [MethodImpl(MethodImplOptions.NoInlining)]
    public static RequestInfo? Current() => Read(Accessor.HttpContext);

    public static RequestInfo? Read(HttpContext? context)
    {
        if (context is null) return null;
        return new RequestInfo(Route((context.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText), context.Request.Method);
    }

    /// <summary>
    /// The matched endpoint's pattern, never the path, with a leading <c>/</c>: ASP.NET Core writes
    /// a minimal API's <c>/customers/{id}</c> with one and a controller's attribute route
    /// <c>api/customers/{id}</c> without, and every integration sends one. Null before routing has
    /// matched an endpoint.
    /// </summary>
    public static string? Route(string? pattern) =>
        pattern is null ? null : pattern.StartsWith('/') ? pattern : "/" + pattern;
}
