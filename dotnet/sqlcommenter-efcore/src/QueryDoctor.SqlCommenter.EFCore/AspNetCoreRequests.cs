using System.Runtime.CompilerServices;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Routing;

namespace QueryDoctor.SqlCommenter.EFCore;

/// <summary>Reads the request ASP.NET Core is serving. The only code here that names ASP.NET Core types.</summary>
internal static class AspNetCoreRequests
{
    // Every HttpContextAccessor reads the same static AsyncLocal, which ASP.NET Core fills for each
    // request once the app registers IHttpContextAccessor. It follows the request across awaits,
    // into async actions and onto the thread EF Core resumes on.
    private static readonly HttpContextAccessor Accessor = new();

    // Not inlined: compiling the caller must not load ASP.NET Core.
    [MethodImpl(MethodImplOptions.NoInlining)]
    public static RequestInfo? Current() => Read(Accessor.HttpContext);

    public static RequestInfo? Read(HttpContext? context)
    {
        if (context is null) return null;
        var endpoint = context.GetEndpoint();
        var action = endpoint?.Metadata.GetMetadata<ControllerActionDescriptor>();
        return new RequestInfo(
            Route((endpoint as RouteEndpoint)?.RoutePattern.RawText),
            context.Request.Method,
            action?.ControllerName,
            // The method's name, as stack inspection sends it: ActionName drops an Async suffix.
            action?.MethodInfo.Name);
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
