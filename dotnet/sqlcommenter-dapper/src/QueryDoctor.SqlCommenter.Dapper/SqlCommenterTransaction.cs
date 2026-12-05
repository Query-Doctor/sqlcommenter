using System.Data;
using System.Data.Common;

namespace QueryDoctor.SqlCommenter.Dapper;

/// <summary>
/// A transaction begun on a <see cref="SqlCommenterConnection"/>. Its <see cref="DbTransaction.Connection"/>
/// is that wrapper, so a statement sent through <c>transaction.Connection</c> is tagged too.
/// </summary>
public sealed class SqlCommenterTransaction : DbTransaction
{
    private readonly SqlCommenterConnection _connection;

    internal SqlCommenterTransaction(SqlCommenterConnection connection, DbTransaction inner)
    {
        _connection = connection;
        Inner = inner;
    }

    /// <summary>
    /// The transaction this one wraps, for code that needs the driver's own type, such as a
    /// command created on <see cref="SqlCommenterConnection.Inner"/> or EF Core's <c>UseTransaction</c>.
    /// </summary>
    public DbTransaction Inner { get; }

    /// <inheritdoc />
    protected override DbConnection DbConnection => _connection;

    /// <inheritdoc />
    public override IsolationLevel IsolationLevel => Inner.IsolationLevel;

    /// <inheritdoc />
    public override bool SupportsSavepoints => Inner.SupportsSavepoints;

    /// <inheritdoc />
    public override void Commit() => Inner.Commit();

    /// <inheritdoc />
    public override Task CommitAsync(CancellationToken cancellationToken = default) => Inner.CommitAsync(cancellationToken);

    /// <inheritdoc />
    public override void Rollback() => Inner.Rollback();

    /// <inheritdoc />
    public override Task RollbackAsync(CancellationToken cancellationToken = default) => Inner.RollbackAsync(cancellationToken);

    /// <inheritdoc />
    public override void Save(string savepointName) => Inner.Save(savepointName);

    /// <inheritdoc />
    public override Task SaveAsync(string savepointName, CancellationToken cancellationToken = default) =>
        Inner.SaveAsync(savepointName, cancellationToken);

    /// <inheritdoc />
    public override void Rollback(string savepointName) => Inner.Rollback(savepointName);

    /// <inheritdoc />
    public override Task RollbackAsync(string savepointName, CancellationToken cancellationToken = default) =>
        Inner.RollbackAsync(savepointName, cancellationToken);

    /// <inheritdoc />
    public override void Release(string savepointName) => Inner.Release(savepointName);

    /// <inheritdoc />
    public override Task ReleaseAsync(string savepointName, CancellationToken cancellationToken = default) =>
        Inner.ReleaseAsync(savepointName, cancellationToken);

    /// <inheritdoc />
    protected override void Dispose(bool disposing)
    {
        if (disposing) Inner.Dispose();
        base.Dispose(disposing);
    }

    /// <inheritdoc />
    public override async ValueTask DisposeAsync()
    {
        await Inner.DisposeAsync().ConfigureAwait(false);
        // Runs Dispose(true), whose second dispose of Inner does nothing.
        await base.DisposeAsync().ConfigureAwait(false);
    }
}
