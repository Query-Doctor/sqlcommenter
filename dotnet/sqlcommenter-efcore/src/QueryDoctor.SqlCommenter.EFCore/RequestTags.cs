namespace QueryDoctor.SqlCommenter.EFCore;

/// <summary>The request a statement is sent in. <c>Controller</c> and <c>Action</c> are set for a controller endpoint.</summary>
internal sealed record RequestInfo(string? Route, string Method, string? Controller, string? Action);

/// <summary>
/// The ASP.NET Core request in scope. This type names no ASP.NET Core type, and reaches the code
/// that does only when ASP.NET Core is loadable, so a console app never loads it.
/// </summary>
internal static class RequestTags
{
    private static readonly bool AspNetCore = IsLoadable("Microsoft.AspNetCore.Http.HttpContextAccessor, Microsoft.AspNetCore.Http");

    public static RequestInfo? Current()
    {
        if (!AspNetCore) return null;
        try
        {
            return AspNetCoreRequests.Current();
        }
        catch
        {
            // Never fail a query due to tagging errors
            return null;
        }
    }

    private static bool IsLoadable(string type)
    {
        try
        {
            return Type.GetType(type, throwOnError: false) is not null;
        }
        catch
        {
            return false;
        }
    }
}
