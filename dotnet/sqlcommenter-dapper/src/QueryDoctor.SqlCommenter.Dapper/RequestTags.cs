namespace QueryDoctor.SqlCommenter.Dapper;

/// <summary>The request a statement is sent in.</summary>
internal sealed record RequestInfo(string? Route, string Method);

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
            // A tag is never worth failing the query over.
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
