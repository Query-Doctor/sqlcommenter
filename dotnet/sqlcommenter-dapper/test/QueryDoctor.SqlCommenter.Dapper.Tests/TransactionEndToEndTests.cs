using System.Transactions;
using Dapper;
using Npgsql;
using static QueryDoctor.SqlCommenter.Dapper.Tests.PostgresEndToEndTests;

namespace QueryDoctor.SqlCommenter.Dapper.Tests;

// Dapper has no transaction API of its own, so there is no callback form to test: it takes the
// ADO.NET transaction the app began, or runs inside an ambient TransactionScope.

/// <summary>Statements sent inside a transaction the app began, and after a savepoint.</summary>
[Collection(Name)]
public sealed class TransactionEndToEndTests : IDisposable
{
    private readonly SqlCommenterConnection _connection;

    public TransactionEndToEndTests()
    {
        Assert.SkipWhen(Target is null, "SQLCOMMENTER_PG is not set");
        _connection = new SqlCommenterConnection(new NpgsqlConnection(ConnectionString.Value));
        _connection.Open();
        Reset();
    }

    public void Dispose() => _connection?.Dispose();

    [Fact]
    public void BeginAndCommitTagEachStatementWithItsLine()
    {
        using var transaction = _connection.BeginTransaction();
        var readLine = Line() + 1;
        var name = _connection.QuerySingle<string>("SELECT name AS m_tx_read FROM sqlc_customer WHERE id = @id", new { id = 1 }, transaction);
        var writeLine = Line() + 1;
        _connection.Execute("UPDATE sqlc_customer SET name = @name WHERE id = @id", new { name, id = 1 }, transaction);
        transaction.Commit();

        const string method = "TransactionEndToEndTests.BeginAndCommitTagEachStatementWithItsLine";
        AssertCallSite(ReadTags(Recorded("m_tx_read")), ThisFile(), readLine, method);
        AssertCallSite(ReadTags(Recorded("UPDATE sqlc_customer")), ThisFile(), writeLine, method);
    }

    [Fact]
    public async Task AsyncBeginAndCommitTagEachStatementWithItsLine()
    {
        var unpooled = With(c => c.Pooling = false);
        await using var connection = new SqlCommenterConnection(new NpgsqlConnection(unpooled));
        await connection.OpenAsync(TestContext.Current.CancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(TestContext.Current.CancellationToken);
        var readLine = Line() + 1;
        var name = await connection.QuerySingleAsync<string>("SELECT name AS m_tx_read FROM sqlc_customer WHERE id = @id", new { id = 2 }, transaction);
        var writeLine = Line() + 1;
        await connection.ExecuteAsync("UPDATE sqlc_customer SET name = @name WHERE id = @id", new { name, id = 2 }, transaction);
        await transaction.CommitAsync(TestContext.Current.CancellationToken);

        const string method = "TransactionEndToEndTests.AsyncBeginAndCommitTagEachStatementWithItsLine";
        AssertCallSite(ReadTags(Recorded("m_tx_read")), ThisFile(), readLine, method);
        AssertCallSite(ReadTags(Recorded("UPDATE sqlc_customer")), ThisFile(), writeLine, method);
    }

    /// <summary>
    /// Repository code often takes only the transaction, and queries through its
    /// <c>Connection</c>: that has to be the wrapper, or the statement goes out untagged.
    /// </summary>
    [Fact]
    public void AQueryThroughTheTransactionsConnectionTagsItsLine()
    {
        using var transaction = _connection.BeginTransaction();
        var line = Line() + 1;
        transaction.Connection!.Execute("UPDATE sqlc_customer SET name = name WHERE id = @id", new { id = 1 }, transaction);
        transaction.Commit();

        AssertCallSite(ReadTags(Recorded("UPDATE sqlc_customer")), ThisFile(), line,
            "TransactionEndToEndTests.AQueryThroughTheTransactionsConnectionTagsItsLine");
    }

    [Fact]
    public async Task AStatementInATransactionScopeTagsItsLine()
    {
        int line;
        using (var scope = new TransactionScope(TransactionScopeAsyncFlowOption.Enabled))
        {
            await using var connection = new SqlCommenterConnection(new NpgsqlConnection(ConnectionString.Value));
            line = Line() + 1;
            await connection.ExecuteAsync("UPDATE sqlc_customer SET name = name WHERE id = @id", new { id = 2 });
            scope.Complete();
        }

        AssertCallSite(ReadTags(Recorded("UPDATE sqlc_customer")), ThisFile(), line,
            "TransactionEndToEndTests.AStatementInATransactionScopeTagsItsLine");
    }

    [Fact]
    public void StatementsAfterASavepointTagTheirLines()
    {
        using var transaction = _connection.BeginTransaction();
        transaction.Save("before_rename");
        var writeLine = Line() + 1;
        _connection.Execute("UPDATE sqlc_customer SET name = 'renamed' WHERE id = @id", new { id = 1 }, transaction);
        transaction.Rollback("before_rename");
        var readLine = Line() + 1;
        var renamed = _connection.ExecuteScalar<long>("SELECT count(*) AS m_after_savepoint FROM sqlc_customer WHERE name = 'renamed'", transaction: transaction);
        transaction.Commit();

        Assert.Equal(0, renamed);
        const string method = "TransactionEndToEndTests.StatementsAfterASavepointTagTheirLines";
        AssertCallSite(ReadTags(Recorded("UPDATE sqlc_customer")), ThisFile(), writeLine, method);
        AssertCallSite(ReadTags(Recorded("m_after_savepoint")), ThisFile(), readLine, method);
    }
}
