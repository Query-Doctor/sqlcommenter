using System.Data;
using System.Data.Common;
using System.Diagnostics.CodeAnalysis;

namespace QueryDoctor.SqlCommenter.Dapper;

/// <summary>
/// A command that sends its text with the caller's comment appended. <see cref="CommandText"/>
/// reads back as it was set: Dapper reads it and sets it again while expanding list and literal
/// parameters, so the comment is appended to the inner command only when it executes or prepares.
/// </summary>
internal sealed class SqlCommenterCommand(DbCommand inner, string comment) : DbCommand
{
    private string _commandText = inner.CommandText;
    private DbTransaction? _transaction;

    [AllowNull]
    public override string CommandText
    {
        get => _commandText;
        set
        {
            _commandText = value ?? "";
            inner.CommandText = _commandText;
        }
    }

    private void ApplyComment()
    {
        // A stored procedure's CommandText is its name, which a comment would break.
        if (CommandType != CommandType.Text || _commandText.Length == 0
            || Comments.AlreadyHasTrailingComment(_commandText))
        {
            inner.CommandText = _commandText;
            return;
        }
        inner.CommandText = Comments.Append(_commandText, comment);
    }

    /// <summary>
    /// The connection the inner command runs on, not the wrapper. Dapper decides whether the
    /// database takes array parameters from this connection's type name (<c>NpgsqlConnection</c>);
    /// given the wrapper it would expand an array into a list of parameters and break
    /// <c>= ANY(@ids)</c>.
    /// </summary>
    protected override DbConnection? DbConnection
    {
        get => inner.Connection;
        set => inner.Connection = value is SqlCommenterConnection wrapper ? wrapper.Inner : value;
    }

    /// <summary>Set to a <see cref="SqlCommenterTransaction"/>, the inner command gets the transaction it wraps.</summary>
    protected override DbTransaction? DbTransaction
    {
        get => _transaction ?? inner.Transaction;
        set
        {
            _transaction = value;
            inner.Transaction = value is SqlCommenterTransaction wrapper ? wrapper.Inner : value;
        }
    }

    public override int CommandTimeout
    {
        get => inner.CommandTimeout;
        set => inner.CommandTimeout = value;
    }

    public override CommandType CommandType
    {
        get => inner.CommandType;
        set => inner.CommandType = value;
    }

    public override bool DesignTimeVisible
    {
        get => inner.DesignTimeVisible;
        set => inner.DesignTimeVisible = value;
    }

    public override UpdateRowSource UpdatedRowSource
    {
        get => inner.UpdatedRowSource;
        set => inner.UpdatedRowSource = value;
    }

    protected override DbParameterCollection DbParameterCollection => inner.Parameters;

    protected override DbParameter CreateDbParameter() => inner.CreateParameter();

    public override void Cancel() => inner.Cancel();

    public override void Prepare()
    {
        ApplyComment();
        inner.Prepare();
    }

    public override Task PrepareAsync(CancellationToken cancellationToken = default)
    {
        ApplyComment();
        return inner.PrepareAsync(cancellationToken);
    }

    protected override DbDataReader ExecuteDbDataReader(CommandBehavior behavior)
    {
        ApplyComment();
        return inner.ExecuteReader(behavior);
    }

    protected override Task<DbDataReader> ExecuteDbDataReaderAsync(
        CommandBehavior behavior, CancellationToken cancellationToken)
    {
        ApplyComment();
        return inner.ExecuteReaderAsync(behavior, cancellationToken);
    }

    public override int ExecuteNonQuery()
    {
        ApplyComment();
        return inner.ExecuteNonQuery();
    }

    public override Task<int> ExecuteNonQueryAsync(CancellationToken cancellationToken)
    {
        ApplyComment();
        return inner.ExecuteNonQueryAsync(cancellationToken);
    }

    public override object? ExecuteScalar()
    {
        ApplyComment();
        return inner.ExecuteScalar();
    }

    public override Task<object?> ExecuteScalarAsync(CancellationToken cancellationToken)
    {
        ApplyComment();
        return inner.ExecuteScalarAsync(cancellationToken);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) inner.Dispose();
        base.Dispose(disposing);
    }

    public override async ValueTask DisposeAsync()
    {
        await inner.DisposeAsync().ConfigureAwait(false);
        // Runs Dispose(true), whose second dispose of the inner command does nothing.
        await base.DisposeAsync().ConfigureAwait(false);
    }
}
