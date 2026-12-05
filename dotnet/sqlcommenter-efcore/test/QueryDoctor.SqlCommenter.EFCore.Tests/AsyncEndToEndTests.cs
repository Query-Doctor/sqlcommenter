using Microsoft.EntityFrameworkCore;
using Shop;
using static QueryDoctor.SqlCommenter.EFCore.Tests.PostgresEndToEndTests;

namespace QueryDoctor.SqlCommenter.EFCore.Tests;

/// <summary>
/// Statements sent after the app has awaited, or from a task or thread it started. Each context is
/// unpooled, so EF Core's own await on opening the connection yields as well.
/// </summary>
[Collection(Name)]
public sealed class AsyncEndToEndTests
{
    public AsyncEndToEndTests()
    {
        if (Target is not null) Fresh();
    }

    [PostgresFact]
    public async Task AQueryAfterTheAppAwaitedTagsItsCallSite()
    {
        await using var db = Context(Unpooled());
        await Task.Yield();
        await Task.Delay(1);

        var line = Line() + 1;
        var names = await db.Customers.OrderBy(c => c.Id).Select(c => c.Name).ToListAsync();

        Assert.Equal(["a", "b"], names);
        AssertCallSite(ReadTags(Recorded("sqlc_ef_customer")), ThisFile(), line,
            "AsyncEndToEndTests.AQueryAfterTheAppAwaitedTagsItsCallSite");
    }

    [PostgresFact]
    public async Task AnAsyncQueryOnATaskTheAppStartedTagsItsCallSite()
    {
        await using var db = Context(Unpooled());

        var line = 0;
        var names = await Task.Run(async () =>
        {
            await Task.Yield();
            line = Line() + 1;
            return await db.Customers.OrderBy(c => c.Id).Select(c => c.Name).ToListAsync();
        });

        Assert.Equal(["a", "b"], names);
        AssertCallSite(ReadTags(Recorded("sqlc_ef_customer")), ThisFile(), line,
            "AsyncEndToEndTests.AnAsyncQueryOnATaskTheAppStartedTagsItsCallSite");
    }

    [PostgresFact]
    public async Task ASyncQueryOnATaskTheAppStartedTagsItsCallSite()
    {
        await using var db = Context(Unpooled());

        var line = Line() + 1;
        var names = await Task.Run(() => db.Customers.OrderBy(c => c.Id).Select(c => c.Name).ToList());

        Assert.Equal(["a", "b"], names);
        AssertCallSite(ReadTags(Recorded("sqlc_ef_customer")), ThisFile(), line,
            "AsyncEndToEndTests.ASyncQueryOnATaskTheAppStartedTagsItsCallSite");
    }

    [PostgresFact]
    public void AQueryOnAThreadTheAppStartedTagsItsCallSite()
    {
        using var db = Context(Unpooled());
        List<string>? names = null;

        var line = Line() + 1;
        var thread = new Thread(() => names = db.Customers.OrderBy(c => c.Id).Select(c => c.Name).ToList());
        thread.Start();
        thread.Join();

        Assert.Equal(["a", "b"], names);
        AssertCallSite(ReadTags(Recorded("sqlc_ef_customer")), ThisFile(), line,
            "AsyncEndToEndTests.AQueryOnAThreadTheAppStartedTagsItsCallSite");
    }
}
