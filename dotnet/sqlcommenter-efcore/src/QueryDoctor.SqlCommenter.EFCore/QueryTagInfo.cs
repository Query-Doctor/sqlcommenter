using Microsoft.EntityFrameworkCore;

namespace QueryDoctor.SqlCommenter.EFCore;

/// <summary>
/// Holds information about the query origin for SQLCommenter tagging.
/// </summary>
public sealed class QueryTagInfo
{
    /// <summary>Source file path where the query originated, sent in full with <c>/</c> separators.</summary>
    public string? FilePath { get; init; }

    /// <summary>Line number in the source file.</summary>
    public int LineNumber { get; init; }

    /// <summary>Column number in the source file, or 0 when unknown, in which case none is sent.</summary>
    public int ColumnNumber { get; init; }

    /// <summary>
    /// Name of the method that initiated the query, as the compiler emitted it. Not sent:
    /// <see cref="FuncName"/> carries the method with its type.
    /// </summary>
    public string? MemberName { get; init; }

    /// <summary>
    /// <c>SimpleClassName.Method</c> of the code that initiated the query, sent as <c>func_name</c>.
    /// Null in top-level statements and when the type is unknown.
    /// </summary>
    public string? FuncName { get; init; }

    /// <summary>Controller action name (for ASP.NET Core controllers).</summary>
    public string? Action { get; init; }

    /// <summary>Controller name without the "Controller" suffix.</summary>
    public string? Controller { get; init; }

    /// <summary>HTTP method (GET, POST, PUT, DELETE, PATCH, HEAD, OPTIONS).</summary>
    public string? HttpMethod { get; init; }

    /// <summary>The route pattern of the request's endpoint, such as <c>/customers/{id}</c>; never the request path.</summary>
    public string? Route { get; init; }

    /// <summary>
    /// Formats the tag info as a SQLCommenter-compatible comment.
    /// Keys are sorted lexicographically per the spec.
    /// </summary>
    /// <param name="includeFrameworkVersion">Whether to include the EF Core framework version tag.</param>
    /// <returns>A SQL comment string, or empty string if no tags are available.</returns>
    public string ToSqlComment(bool includeFrameworkVersion = true)
    {
        var pairs = new SortedDictionary<string, string>(StringComparer.Ordinal);

        if (!string.IsNullOrEmpty(Action))
        {
            pairs["action"] = Action;
        }

        if (!string.IsNullOrEmpty(Controller))
        {
            pairs["controller"] = Controller;
        }

        pairs["db_driver"] = "efcore";

        if (!string.IsNullOrEmpty(FilePath))
        {
            // Never shortened: a path cut at src/ can name two files, and cannot be opened.
            var normalizedPath = FilePath.Replace('\\', '/');
            var location = normalizedPath;
            if (LineNumber > 0)
            {
                location += $":{LineNumber}";
                if (ColumnNumber > 0) location += $":{ColumnNumber}";
            }
            pairs["file"] = location;
        }

        if (includeFrameworkVersion)
        {
            var efCoreVersion = typeof(DbContext).Assembly.GetName().Version;
            var major = efCoreVersion?.Major ?? 8;
            var minor = efCoreVersion?.Minor ?? 0;
            pairs["framework"] = $"efcore:{major}.{minor}";
        }

        if (!string.IsNullOrEmpty(FuncName))
        {
            pairs["func_name"] = FuncName;
        }

        if (!string.IsNullOrEmpty(HttpMethod))
        {
            pairs["method"] = HttpMethod;
        }

        if (!string.IsNullOrEmpty(Route))
        {
            pairs["route"] = Route;
        }

        if (pairs.Count == 0)
            return string.Empty;

        var formattedPairs = pairs.Select(kvp => $"{EncodeKey(kvp.Key)}={EncodeValue(kvp.Value)}");
        return $"/*{string.Join(",", formattedPairs)}*/";
    }

    private static string EncodeKey(string key)
    {
        var encoded = Uri.EscapeDataString(key);
        return EscapeMetaCharacters(encoded);
    }

    private static string EncodeValue(string value)
    {
        var urlEncoded = Uri.EscapeDataString(value);
        var escaped = urlEncoded.Replace("'", "\\'");
        return $"'{escaped}'";
    }

    private static string EscapeMetaCharacters(string value)
    {
        return value.Replace("\\", "\\\\").Replace("'", "\\'");
    }
}
