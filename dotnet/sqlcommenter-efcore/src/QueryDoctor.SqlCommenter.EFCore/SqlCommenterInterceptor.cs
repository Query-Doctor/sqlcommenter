using System.Data.Common;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace QueryDoctor.SqlCommenter.EFCore;

/// <summary>
/// EF Core command interceptor that appends SQLCommenter-formatted comments to queries.
/// Comments include source file location and method name for debugging and profiling.
/// </summary>
public class SqlCommenterInterceptor : DbCommandInterceptor
{
    private readonly SqlCommenterOptions _options;

    /// <summary>
    /// Initializes a new instance of <see cref="SqlCommenterInterceptor"/>.
    /// </summary>
    /// <param name="options">Configuration options. If <c>null</c>, default options are used.</param>
    public SqlCommenterInterceptor(SqlCommenterOptions? options = null)
    {
        _options = options ?? new SqlCommenterOptions();
    }

    /// <inheritdoc />
    public override InterceptionResult<DbDataReader> ReaderExecuting(
        DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result)
    {
        AppendSqlComment(command);
        return base.ReaderExecuting(command, eventData, result);
    }

    /// <inheritdoc />
    public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
        CancellationToken cancellationToken = default)
    {
        AppendSqlComment(command);
        return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
    }

    /// <inheritdoc />
    public override InterceptionResult<int> NonQueryExecuting(
        DbCommand command, CommandEventData eventData, InterceptionResult<int> result)
    {
        AppendSqlComment(command);
        return base.NonQueryExecuting(command, eventData, result);
    }

    /// <inheritdoc />
    public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<int> result,
        CancellationToken cancellationToken = default)
    {
        AppendSqlComment(command);
        return base.NonQueryExecutingAsync(command, eventData, result, cancellationToken);
    }

    /// <inheritdoc />
    public override InterceptionResult<object> ScalarExecuting(
        DbCommand command, CommandEventData eventData, InterceptionResult<object> result)
    {
        AppendSqlComment(command);
        return base.ScalarExecuting(command, eventData, result);
    }

    /// <inheritdoc />
    public override ValueTask<InterceptionResult<object>> ScalarExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<object> result,
        CancellationToken cancellationToken = default)
    {
        AppendSqlComment(command);
        return base.ScalarExecutingAsync(command, eventData, result, cancellationToken);
    }

    private void AppendSqlComment(DbCommand command)
    {
        if (!_options.Enabled)
            return;

        if (EndsWithComment(command.CommandText))
            return;

        try
        {
            var tagInfo = GetTagInfo();
            if (tagInfo != null)
            {
                var comment = tagInfo.ToSqlComment(_options.IncludeFrameworkVersion);
                if (!string.IsNullOrEmpty(comment))
                {
                    command.CommandText = Append(command.CommandText, comment);
                }
            }
        }
        catch
        {
            // Never fail a query due to tagging errors
        }
    }

    /// <summary>
    /// Readers take only the last comment, so ours would hide one already at the end. A comment
    /// elsewhere, such as an optimizer hint or a TagWith line, is not tags and stays.
    /// </summary>
    private static bool EndsWithComment(string sql)
    {
        var end = sql.TrimEnd();
        if (end.EndsWith(';')) end = end[..^1].TrimEnd();
        return end.EndsWith("*/", StringComparison.Ordinal);
    }

    /// <summary>Keeps a trailing <c>;</c> last: Postgres records a statement without a comment that follows it.</summary>
    private static string Append(string sql, string comment)
    {
        var end = sql.TrimEnd();
        if (!end.EndsWith(';')) return $"{sql} {comment}";
        return $"{end[..^1].TrimEnd()} {comment};";
    }

    private QueryTagInfo? GetTagInfo()
    {
        var explicitContext = QueryTaggingContext.Current;
        if (explicitContext != null)
            return explicitContext;

        if (_options.EnableStackInspection)
            return InspectStackForCallerInfo();

        return null;
    }

    private QueryTagInfo? InspectStackForCallerInfo()
    {
        try
        {
            if (CallerFinder.Find(_options.MaxStackDepth) is not { Source: { } method } frame)
                return null;

            var declaringType = method.DeclaringType!;
            return new QueryTagInfo
            {
                // Line 0 is a hidden sequence point: compiler-generated code with no line of its own.
                FilePath = frame.Line > 0 ? frame.File : null,
                LineNumber = frame.Line,
                ColumnNumber = frame.Column,
                MemberName = method.Name,
                FuncName = CallerFinder.FuncName(frame.Type!, frame.Method),
                Controller = GetControllerName(declaringType),
                Action = GetActionName(declaringType, method),
                HttpMethod = GetHttpMethod(method)
            };
        }
        catch
        {
            // Stack inspection can fail in various scenarios
        }

        return null;
    }

    private static string? GetControllerName(Type type)
    {
        var name = type.Name;
        if (name.EndsWith("Controller", StringComparison.OrdinalIgnoreCase))
            return name[..^"Controller".Length];
        return null;
    }

    private static string? GetActionName(Type declaringType, System.Reflection.MethodBase method)
    {
        if (!declaringType.Name.EndsWith("Controller", StringComparison.OrdinalIgnoreCase))
            return null;
        return method.Name;
    }

    private static string? GetHttpMethod(System.Reflection.MethodBase method)
    {
        var attrs = method.GetCustomAttributes(false);
        foreach (var attr in attrs)
        {
            var attrName = attr.GetType().Name;
            var httpMethod = attrName switch
            {
                "HttpGetAttribute" => "GET",
                "HttpPostAttribute" => "POST",
                "HttpPutAttribute" => "PUT",
                "HttpDeleteAttribute" => "DELETE",
                "HttpPatchAttribute" => "PATCH",
                "HttpHeadAttribute" => "HEAD",
                "HttpOptionsAttribute" => "OPTIONS",
                _ => null
            };
            if (httpMethod != null) return httpMethod;
        }
        return null;
    }
}
