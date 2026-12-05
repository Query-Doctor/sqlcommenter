using System.Data;
using System.Data.Common;
using System.Diagnostics.CodeAnalysis;

namespace QueryDoctor.SqlCommenter.Dapper;

/// <summary>
/// Wraps a <see cref="DbConnection"/> so every command created on it is sent with a SQLCommenter
/// comment naming the file, line and method that issued it. Hand this to Dapper in place of the
/// connection it wraps:
/// <code>
/// using var connection = new SqlCommenterConnection(dataSource.CreateConnection());
/// var orders = await connection.QueryAsync&lt;Order&gt;("select * from orders where status = @status", new { status });
/// </code>
/// </summary>
public sealed class SqlCommenterConnection : DbConnection
{
    /// <summary>Wraps <paramref name="inner"/>; disposing the wrapper disposes it.</summary>
    public SqlCommenterConnection(DbConnection inner)
    {
        Inner = inner ?? throw new ArgumentNullException(nameof(inner));
        Inner.StateChange += ForwardStateChange;
    }

    /// <summary>The connection this one wraps.</summary>
    public DbConnection Inner { get; }

    /// <summary>
    /// The caller is read here, not when the command executes. Dapper creates the command before
    /// its first <c>await</c> (opening a closed connection), and once that await has yielded the
    /// app's frames are no longer on the stack.
    /// </summary>
    protected override DbCommand CreateDbCommand() => new SqlCommenterCommand(Inner.CreateCommand(), Tag());

    internal static string Tag()
    {
        var tags = new List<KeyValuePair<string, string>>(5) { new("db_driver", "dapper") };
        var caller = CallerFinder.Find();
        if (caller?.File is not null) tags.Add(new("file", caller.File));
        if (caller?.FuncName is not null) tags.Add(new("func_name", caller.FuncName));
        if (RequestTags.Current() is { } request)
        {
            tags.Add(new("method", request.Method));
            if (request.Route is not null) tags.Add(new("route", request.Route));
        }
        return Comments.Serialize(tags);
    }

    private void ForwardStateChange(object sender, StateChangeEventArgs e) => OnStateChange(e);

    /// <inheritdoc />
    [AllowNull]
    public override string ConnectionString
    {
        get => Inner.ConnectionString;
        set => Inner.ConnectionString = value;
    }

    /// <inheritdoc />
    public override int ConnectionTimeout => Inner.ConnectionTimeout;

    /// <inheritdoc />
    public override string Database => Inner.Database;

    /// <inheritdoc />
    public override string DataSource => Inner.DataSource;

    /// <inheritdoc />
    public override string ServerVersion => Inner.ServerVersion;

    /// <inheritdoc />
    public override ConnectionState State => Inner.State;

    /// <inheritdoc />
    public override void ChangeDatabase(string databaseName) => Inner.ChangeDatabase(databaseName);

    /// <inheritdoc />
    public override Task ChangeDatabaseAsync(string databaseName, CancellationToken cancellationToken = default) =>
        Inner.ChangeDatabaseAsync(databaseName, cancellationToken);

    /// <inheritdoc />
    public override void Open() => Inner.Open();

    /// <inheritdoc />
    public override Task OpenAsync(CancellationToken cancellationToken) => Inner.OpenAsync(cancellationToken);

    /// <inheritdoc />
    public override void Close() => Inner.Close();

    /// <inheritdoc />
    public override Task CloseAsync() => Inner.CloseAsync();

    /// <summary>Begins a transaction on the inner connection, wrapped so its <c>Connection</c> is this wrapper.</summary>
    protected override DbTransaction BeginDbTransaction(IsolationLevel isolationLevel) =>
        new SqlCommenterTransaction(this, Inner.BeginTransaction(isolationLevel));

    /// <inheritdoc cref="BeginDbTransaction" />
    protected override async ValueTask<DbTransaction> BeginDbTransactionAsync(
        IsolationLevel isolationLevel, CancellationToken cancellationToken) =>
        new SqlCommenterTransaction(this, await Inner.BeginTransactionAsync(isolationLevel, cancellationToken).ConfigureAwait(false));

    /// <inheritdoc />
    public override void EnlistTransaction(System.Transactions.Transaction? transaction) =>
        Inner.EnlistTransaction(transaction);

    /// <inheritdoc />
    public override DataTable GetSchema() => Inner.GetSchema();

    /// <inheritdoc />
    public override DataTable GetSchema(string collectionName) => Inner.GetSchema(collectionName);

    /// <inheritdoc />
    public override DataTable GetSchema(string collectionName, string?[] restrictionValues) =>
        Inner.GetSchema(collectionName, restrictionValues);

    /// <inheritdoc />
    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            Inner.StateChange -= ForwardStateChange;
            Inner.Dispose();
        }
        base.Dispose(disposing);
    }

    /// <inheritdoc />
    public override async ValueTask DisposeAsync()
    {
        Inner.StateChange -= ForwardStateChange;
        await Inner.DisposeAsync().ConfigureAwait(false);
        // Runs Dispose(true), whose second dispose of Inner does nothing.
        await base.DisposeAsync().ConfigureAwait(false);
    }
}
