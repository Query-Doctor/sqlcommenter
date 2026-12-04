using System.Data.Common;
using System.Reflection;
using System.Runtime.CompilerServices;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Storage;

namespace QueryDoctor.SqlCommenter.EFCore;

/// <summary>
/// EF Core command interceptor that appends SQLCommenter-formatted comments to queries.
/// Comments include source file location and method name for debugging and profiling.
/// </summary>
public class SqlCommenterInterceptor : DbCommandInterceptor, IDbConnectionInterceptor, ISaveChangesInterceptor
{
    private readonly SqlCommenterOptions _options;

    // The caller is read when EF Core creates the command, kept here, and written into the
    // command text when it executes. An await that yields before the command is created leaves
    // a stack without the app's frames, and two callers stand in for it:
    // - For a reader, EF Core awaits opening the connection inside RelationalCommand, before it
    //   creates the command. The caller seen as that open began is used for the first command
    //   on that connection. An open the app makes itself is not inside RelationalCommand and is
    //   not used, since the next command may come from another line.
    // - An async SaveChanges can await opening the connection, beginning a transaction and
    //   earlier batches. The caller seen as it began is used for its commands until it ends.
    private readonly ConditionalWeakTable<DbConnection, QueryTagInfo> _openingCallers = new();
    private readonly ConditionalWeakTable<DbContext, QueryTagInfo> _savingCallers = new();
    private readonly ConditionalWeakTable<DbCommand, QueryTagInfo> _commandCallers = new();

    // Recorded for a command whose caller was looked for and not found, so that it is not looked
    // for again at execution, where the stack may hold unrelated frames.
    private static readonly QueryTagInfo NoCaller = new();

    // The method an async or iterator state machine was compiled from, by state machine type.
    private static readonly ConditionalWeakTable<Type, MethodBase> WrittenMethods = new();

    /// <summary>
    /// Initializes a new instance of <see cref="SqlCommenterInterceptor"/>.
    /// </summary>
    /// <param name="options">Configuration options. If <c>null</c>, default options are used.</param>
    public SqlCommenterInterceptor(SqlCommenterOptions? options = null)
    {
        _options = options ?? new SqlCommenterOptions();
    }

    /// <inheritdoc />
    public override DbCommand CommandCreated(CommandEndEventData eventData, DbCommand result)
    {
        if (!_options.Enabled || !_options.EnableStackInspection)
            return result;

        var caller = InspectStackForCallerInfo();
        var connection = result.Connection ?? eventData?.Connection;
        if (connection != null && _openingCallers.TryGetValue(connection, out var opening))
        {
            _openingCallers.Remove(connection);
            caller ??= opening;
        }
        if (caller == null && eventData?.Context is { } context && _savingCallers.TryGetValue(context, out var saving))
        {
            caller = saving;
        }
        _commandCallers.AddOrUpdate(result, caller ?? NoCaller);
        return result;
    }

    ValueTask<InterceptionResult> IDbConnectionInterceptor.ConnectionOpeningAsync(
        DbConnection connection, ConnectionEventData eventData, InterceptionResult result,
        CancellationToken cancellationToken)
    {
        // A synchronous open never leaves the app's frames, so only the async one is watched.
        if (_options.Enabled && _options.EnableStackInspection)
        {
            if (InspectStackForCallerInfo(via: typeof(RelationalCommand)) is { } caller) _openingCallers.AddOrUpdate(connection, caller);
            else _openingCallers.Remove(connection);
        }
        return new ValueTask<InterceptionResult>(result);
    }

    ValueTask<InterceptionResult<int>> ISaveChangesInterceptor.SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken)
    {
        // A synchronous SaveChanges never leaves the app's frames, so only the async one is watched.
        if (_options.Enabled && _options.EnableStackInspection && eventData.Context is { } context)
        {
            if (InspectStackForCallerInfo() is { } caller) _savingCallers.AddOrUpdate(context, caller);
            else _savingCallers.Remove(context);
        }
        return new ValueTask<InterceptionResult<int>>(result);
    }

    ValueTask<int> ISaveChangesInterceptor.SavedChangesAsync(
        SaveChangesCompletedEventData eventData, int result, CancellationToken cancellationToken)
    {
        EndSaving(eventData.Context);
        return new ValueTask<int>(result);
    }

    Task ISaveChangesInterceptor.SaveChangesFailedAsync(
        DbContextErrorEventData eventData, CancellationToken cancellationToken)
    {
        EndSaving(eventData.Context);
        return Task.CompletedTask;
    }

    Task ISaveChangesInterceptor.SaveChangesCanceledAsync(
        DbContextEventData eventData, CancellationToken cancellationToken)
    {
        EndSaving(eventData.Context);
        return Task.CompletedTask;
    }

    private void EndSaving(DbContext? context)
    {
        if (context != null) _savingCallers.Remove(context);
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
            var tagInfo = GetTagInfo(command);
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

    private QueryTagInfo? GetTagInfo(DbCommand command)
    {
        var explicitContext = QueryTaggingContext.Current;
        var caller = explicitContext ?? GetCaller(command);
        // Read as the statement executes: the request flows with the async context, which the
        // stack does not.
        var request = RequestTags.Current();
        if (request == null) return caller;
        return WithRequest(caller ?? NoCaller, request, isExplicit: explicitContext != null);
    }

    private QueryTagInfo? GetCaller(DbCommand command)
    {
        if (_commandCallers.TryGetValue(command, out var caller))
            return ReferenceEquals(caller, NoCaller) ? null : caller;

        // A command EF Core did not report creating, such as one built by hand.
        if (_options.EnableStackInspection)
            return InspectStackForCallerInfo();

        return null;
    }

    /// <summary>
    /// Values set with <see cref="QueryTaggingContext"/> win, then the request's, then those stack
    /// inspection found. The request's controller and action name the endpoint even when the
    /// statement comes from a service it calls.
    /// </summary>
    private static QueryTagInfo WithRequest(QueryTagInfo caller, RequestInfo request, bool isExplicit)
    {
        var explicitAction = isExplicit && (caller.Controller != null || caller.Action != null);
        var requestAction = request.Controller != null && !explicitAction;
        return new QueryTagInfo
        {
            FilePath = caller.FilePath,
            LineNumber = caller.LineNumber,
            ColumnNumber = caller.ColumnNumber,
            MemberName = caller.MemberName,
            FuncName = caller.FuncName,
            Controller = requestAction ? request.Controller : caller.Controller,
            Action = requestAction ? request.Action : caller.Action,
            HttpMethod = isExplicit && caller.HttpMethod != null ? caller.HttpMethod : request.Method,
            Route = isExplicit && caller.Route != null ? caller.Route : request.Route,
        };
    }

    private QueryTagInfo? InspectStackForCallerInfo(Type? via = null)
    {
        try
        {
            if (CallerFinder.Find(_options.MaxStackDepth, via) is not { Source: { } method } frame)
                return null;

            var (declaringType, written) = WrittenMethod(method);
            return new QueryTagInfo
            {
                // Line 0 is a hidden sequence point: compiler-generated code with no line of its own.
                FilePath = frame.Line > 0 ? frame.File : null,
                LineNumber = frame.Line,
                ColumnNumber = frame.Column,
                MemberName = method.Name,
                FuncName = CallerFinder.FuncName(frame.Type!, frame.Method),
                Controller = GetControllerName(declaringType),
                Action = GetActionName(declaringType, written),
                HttpMethod = GetHttpMethod(method)
            };
        }
        catch
        {
            // Stack inspection can fail in various scenarios
        }

        return null;
    }

    /// <summary>
    /// The method as written, with its type. An async or iterator method runs as <c>MoveNext</c>
    /// of a state machine nested in its type, which does not carry its name.
    /// </summary>
    private static (Type Type, MethodBase Method) WrittenMethod(MethodBase method)
    {
        var type = method.DeclaringType!;
        if (method.Name != "MoveNext" || type.DeclaringType is not { } owner) return (type, method);
        var written = WrittenMethods.GetValue(type, machine =>
        {
            const BindingFlags all = BindingFlags.Instance | BindingFlags.Static | BindingFlags.Public
                | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
            return owner.GetMethods(all).FirstOrDefault(candidate =>
                candidate.GetCustomAttribute<StateMachineAttribute>(false)?.StateMachineType == machine) ?? method;
        });
        return ReferenceEquals(written, method) ? (type, method) : (owner, written);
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
