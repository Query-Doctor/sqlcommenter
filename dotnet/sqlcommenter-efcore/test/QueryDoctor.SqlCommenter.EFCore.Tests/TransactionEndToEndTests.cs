using Microsoft.EntityFrameworkCore;
using Shop;
using static QueryDoctor.SqlCommenter.EFCore.Tests.PostgresEndToEndTests;

namespace QueryDoctor.SqlCommenter.EFCore.Tests;

/// <summary>
/// Statements sent inside a transaction the app opened. EF Core sends writes when SaveChanges
/// runs, not when they are added, so a write names the SaveChanges line.
/// </summary>
[Collection(Name)]
public sealed class TransactionEndToEndTests : IDisposable
{
    private readonly ShopContext _db = null!;

    public TransactionEndToEndTests()
    {
        if (Target is null) return;
        _db = Context(ConnectionString.Value);
        Fresh();
    }

    public void Dispose() => _db?.Dispose();

    [PostgresFact]
    public void BeginAndCommitTagEachStatementWithItsLine()
    {
        using var transaction = _db.Database.BeginTransaction();
        var readLine = Line() + 1;
        var customer = _db.Customers.Single(c => c.Id == 1);
        customer.Name = "renamed";
        var saveLine = Line() + 1;
        _db.SaveChanges();
        transaction.Commit();

        const string method = "TransactionEndToEndTests.BeginAndCommitTagEachStatementWithItsLine";
        AssertCallSite(ReadTags(Recorded("FROM sqlc_ef_customer AS s")), ThisFile(), readLine, method);
        AssertCallSite(ReadTags(Recorded("UPDATE sqlc_ef_customer")), ThisFile(), saveLine, method);
    }

    [PostgresFact]
    public async Task AsyncBeginAndCommitTagEachStatementWithItsLine()
    {
        // Unpooled, so beginning the transaction opens a connection, and that await yields.
        await using var db = Context(Unpooled());
        await using var transaction = await db.Database.BeginTransactionAsync();
        var readLine = Line() + 1;
        var customer = await db.Customers.SingleAsync(c => c.Id == 2);
        customer.Name = "renamed";
        var saveLine = Line() + 1;
        await db.SaveChangesAsync();
        await transaction.CommitAsync();

        const string method = "TransactionEndToEndTests.AsyncBeginAndCommitTagEachStatementWithItsLine";
        AssertCallSite(ReadTags(Recorded("FROM sqlc_ef_customer AS s")), ThisFile(), readLine, method);
        AssertCallSite(ReadTags(Recorded("UPDATE sqlc_ef_customer")), ThisFile(), saveLine, method);
    }

    /// <summary>
    /// EF Core has no transaction callback of its own. The execution strategy's is the one its
    /// docs give for a transaction under retries; the lambda is named after the method holding it.
    /// </summary>
    [PostgresFact]
    public async Task ATransactionInTheExecutionStrategyCallbackTagsItsLines()
    {
        var readLine = 0;
        var saveLine = 0;
        await _db.Database.CreateExecutionStrategy().ExecuteAsync(async () =>
        {
            await using var transaction = await _db.Database.BeginTransactionAsync();
            readLine = Line() + 1;
            var customer = await _db.Customers.SingleAsync(c => c.Id == 1);
            customer.Name = "renamed";
            saveLine = Line() + 1;
            await _db.SaveChangesAsync();
            await transaction.CommitAsync();
        });

        const string method = "TransactionEndToEndTests.ATransactionInTheExecutionStrategyCallbackTagsItsLines";
        AssertCallSite(ReadTags(Recorded("FROM sqlc_ef_customer AS s")), ThisFile(), readLine, method);
        AssertCallSite(ReadTags(Recorded("UPDATE sqlc_ef_customer")), ThisFile(), saveLine, method);
    }

    [PostgresFact]
    public async Task StatementsAfterASavepointTagTheirLines()
    {
        await using var transaction = await _db.Database.BeginTransactionAsync();
        await transaction.CreateSavepointAsync("before_rename");
        var customer = await _db.Customers.SingleAsync(c => c.Id == 2);
        customer.Name = "renamed";
        var saveLine = Line() + 1;
        await _db.SaveChangesAsync();
        await transaction.RollbackToSavepointAsync("before_rename");
        var countLine = Line() + 1;
        var count = await _db.Customers.CountAsync(c => c.Name == "renamed");
        await transaction.CommitAsync();

        Assert.Equal(0, count);
        const string method = "TransactionEndToEndTests.StatementsAfterASavepointTagTheirLines";
        AssertCallSite(ReadTags(Recorded("UPDATE sqlc_ef_customer")), ThisFile(), saveLine, method);
        AssertCallSite(ReadTags(Recorded("SELECT count(*)")), ThisFile(), countLine, method);
    }

    /// <summary>
    /// SaveChanges sends several writes as one command, which Npgsql sends as one statement each,
    /// and pg_stat_statements records each on its own. A comment on the last alone would leave
    /// the others with no call site, for good: the first text recorded is the one kept.
    /// </summary>
    [PostgresFact]
    public async Task EveryStatementOfABatchedSaveChangesTagsItsLine()
    {
        Execute("INSERT INTO sqlc_ef_customer (id, name) VALUES (1000, 'gone'); SELECT pg_stat_statements_reset()");
        await using var transaction = await _db.Database.BeginTransactionAsync();
        var customers = await _db.Customers.OrderBy(c => c.Id).ToListAsync();
        customers[0].Name = "renamed";
        _db.Customers.Remove(customers[2]);
        _db.Customers.Add(new Customer { Name = "added" });
        var saveLine = Line() + 1;
        await _db.SaveChangesAsync();
        await transaction.CommitAsync();

        const string method = "TransactionEndToEndTests.EveryStatementOfABatchedSaveChangesTagsItsLine";
        AssertCallSite(ReadTags(Recorded("UPDATE sqlc_ef_customer")), ThisFile(), saveLine, method);
        AssertCallSite(ReadTags(Recorded("DELETE FROM sqlc_ef_customer")), ThisFile(), saveLine, method);
        AssertCallSite(ReadTags(Recorded("INSERT INTO sqlc_ef_customer")), ThisFile(), saveLine, method);
    }
}
