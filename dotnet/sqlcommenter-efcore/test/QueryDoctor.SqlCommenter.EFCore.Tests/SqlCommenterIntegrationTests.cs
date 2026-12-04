using System.Data.Common;
using System.Runtime.CompilerServices;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace QueryDoctor.SqlCommenter.EFCore.Tests;

public class SqlCommenterIntegrationTests : IDisposable
{
    private readonly SqliteConnection _connection;

    public SqlCommenterIntegrationTests()
    {
        _connection = new SqliteConnection("Data Source=:memory:");
        _connection.Open();
    }

    public void Dispose() => _connection.Dispose();

    private (TestDbContext context, SqlCapturingInterceptor captor) CreateContext(
        Action<SqlCommenterOptions>? configure = null)
    {
        var captor = new SqlCapturingInterceptor();
        var optionsBuilder = new DbContextOptionsBuilder<TestDbContext>().UseSqlite(_connection);
        if (configure != null) optionsBuilder.AddSqlCommenter(configure);
        else optionsBuilder.AddSqlCommenter(o => o.EnableStackInspection = false);
        optionsBuilder.AddInterceptors(captor);
        var context = new TestDbContext(optionsBuilder.Options);
        context.Database.EnsureCreated();
        captor.CapturedCommands.Clear();
        return (context, captor);
    }

    [Fact]
    public async Task RealQuery_AppendsDbDriverTag()
    {
        var (context, captor) = CreateContext();
        using (QueryTaggingContext.SetContext(action: "Query"))
        { await context.Items.ToListAsync(); }
        Assert.NotEmpty(captor.CapturedCommands);
        var sql = captor.CapturedCommands.First(c => c.Contains("Items"));
        Assert.Contains("db_driver='efcore'", sql);
    }

    [Fact]
    public async Task RealQuery_WithExplicitContext_IncludesControllerAndAction()
    {
        var (context, captor) = CreateContext(o => o.EnableStackInspection = false);
        using (QueryTaggingContext.SetContext(action: "List", controller: "Items"))
        { await context.Items.ToListAsync(); }
        var sql = captor.CapturedCommands.First(c => c.Contains("Items"));
        Assert.Contains("func_name='SqlCommenterIntegrationTests.RealQuery_WithExplicitContext_IncludesControllerAndAction'", sql);
        Assert.Contains("action='List'", sql);
        Assert.Contains("controller='Items'", sql);
    }

    [Fact]
    public void StackInspection_TagsTheLineThatRanTheQuery()
    {
        var (context, captor) = CreateContext(o => o.EnableStackInspection = true);
        var line = Line() + 1;
        context.Items.ToList();
        var sql = captor.CapturedCommands.First(c => c.Contains("Items"));
        Assert.Contains($"file='{Uri.EscapeDataString(ThisFile())}%3A{line}%3A", sql);
        Assert.Contains("func_name='SqlCommenterIntegrationTests.StackInspection_TagsTheLineThatRanTheQuery'", sql);
    }

    [Fact]
    public async Task StackInspection_TagsTheLineThatRanAnAsyncQuery()
    {
        var (context, captor) = CreateContext(o => o.EnableStackInspection = true);
        var line = Line() + 1;
        await context.Items.ToListAsync();
        var sql = captor.CapturedCommands.First(c => c.Contains("Items"));
        Assert.Contains($"file='{Uri.EscapeDataString(ThisFile())}%3A{line}%3A", sql);
        Assert.Contains("func_name='SqlCommenterIntegrationTests.StackInspection_TagsTheLineThatRanAnAsyncQuery'", sql);
    }

    [Fact]
    public async Task StackInspection_TagsTheLineThatSavedChanges()
    {
        var (context, captor) = CreateContext(o => o.EnableStackInspection = true);
        context.Items.Add(new TestItem { Name = "Test" });
        var line = Line() + 1;
        await context.SaveChangesAsync();
        var sql = captor.CapturedCommands.First(c => c.Contains("INSERT"));
        Assert.Contains($"file='{Uri.EscapeDataString(ThisFile())}%3A{line}%3A", sql);
    }

    [Fact]
    public async Task StackInspection_TagsAnAsyncQueryWhoseConnectionOpenYields()
    {
        // Once the open yields, the query runs on in a continuation, without the app's frames.
        var database = $"Data Source=yield-{Guid.NewGuid()};Mode=Memory;Cache=Shared";
        using var keepAlive = new SqliteConnection(database);
        keepAlive.Open();
        var captor = new SqlCapturingInterceptor();
        var options = new DbContextOptionsBuilder<TestDbContext>().UseSqlite(new YieldingSqliteConnection(database));
        options.AddSqlCommenter();
        options.AddInterceptors(captor);
        await using var context = new TestDbContext(options.Options);
        await context.Database.EnsureCreatedAsync();

        var line = Line() + 1;
        await context.Items.ToListAsync();

        var sql = captor.CapturedCommands.Last(c => c.Contains("Items"));
        Assert.Contains($"file='{Uri.EscapeDataString(ThisFile())}%3A{line}%3A", sql);
        Assert.Contains("func_name='SqlCommenterIntegrationTests.StackInspection_TagsAnAsyncQueryWhoseConnectionOpenYields'", sql);
    }

    [Fact]
    public async Task StackInspection_DoesNotLendTheOpenersCallSiteToALaterQuery()
    {
        var database = $"Data Source=yield-{Guid.NewGuid()};Mode=Memory;Cache=Shared";
        using var keepAlive = new SqliteConnection(database);
        keepAlive.Open();
        var captor = new SqlCapturingInterceptor();
        var options = new DbContextOptionsBuilder<TestDbContext>().UseSqlite(new YieldingSqliteConnection(database));
        options.AddSqlCommenter();
        options.AddInterceptors(captor);
        await using var context = new TestDbContext(options.Options);
        await context.Database.EnsureCreatedAsync();
        await context.Database.OpenConnectionAsync();

        var line = Line() + 1;
        await context.Items.ToListAsync();

        var sql = captor.CapturedCommands.Last(c => c.Contains("Items"));
        Assert.Contains($"file='{Uri.EscapeDataString(ThisFile())}%3A{line}%3A", sql);
    }

    [Fact]
    public async Task StackInspection_TagsSaveChangesAfterAnOpenTheAppMadeItself()
    {
        // The transaction SaveChanges begins yields, so its commands run without the app's frames,
        // on a connection the app opened elsewhere.
        var database = $"Data Source=yield-{Guid.NewGuid()};Mode=Memory;Cache=Shared";
        using var keepAlive = new SqliteConnection(database);
        keepAlive.Open();
        var captor = new SqlCapturingInterceptor();
        var options = new DbContextOptionsBuilder<TestDbContext>().UseSqlite(new YieldingSqliteConnection(database));
        options.AddSqlCommenter();
        options.AddInterceptors(captor);
        await using var context = new TestDbContext(options.Options);
        await context.Database.EnsureCreatedAsync();
        await context.Database.OpenConnectionAsync();
        context.Items.AddRange(new TestItem { Name = "a" }, new TestItem { Name = "b" });

        var line = Line() + 1;
        await context.SaveChangesAsync();

        var inserts = captor.CapturedCommands.Where(c => c.Contains("INSERT")).ToList();
        Assert.Equal(2, inserts.Count);
        Assert.All(inserts, sql => Assert.Contains($"file='{Uri.EscapeDataString(ThisFile())}%3A{line}%3A", sql));
    }

    private static int Line([CallerLineNumber] int line = 0) => line;

    private static string ThisFile([CallerFilePath] string file = "") => file;

    [Fact]
    public async Task Disabled_DoesNotAppendToRealQuery()
    {
        var (context, captor) = CreateContext(o => o.Enabled = false);
        using (QueryTaggingContext.SetContext(action: "Test"))
        { await context.Items.ToListAsync(); }
        var sql = captor.CapturedCommands.First(c => c.Contains("Items"));
        Assert.DoesNotContain("/*", sql);
    }

    [Fact]
    public async Task RealInsert_AppendsComment()
    {
        var (context, captor) = CreateContext(o => o.EnableStackInspection = false);
        using (QueryTaggingContext.SetContext(action: "Create", controller: "Items"))
        {
            context.Items.Add(new TestItem { Name = "Test" });
            await context.SaveChangesAsync();
        }
        var sql = captor.CapturedCommands.First(c => c.Contains("INSERT"));
        Assert.Contains("db_driver='efcore'", sql);
        Assert.Contains("action='Create'", sql);
    }
}

public class TestDbContext : DbContext
{
    public TestDbContext(DbContextOptions<TestDbContext> options) : base(options) { }
    public DbSet<TestItem> Items => Set<TestItem>();
}

public class TestItem
{
    public int Id { get; set; }
    public string Name { get; set; } = "";
}

/// <summary>A connection whose async open and begin-transaction yield, as real network round trips do.</summary>
public class YieldingSqliteConnection(string connectionString) : SqliteConnection(connectionString)
{
    public override async Task OpenAsync(CancellationToken cancellationToken)
    {
        await Task.Yield();
        Open();
    }

    protected override async ValueTask<DbTransaction> BeginDbTransactionAsync(
        System.Data.IsolationLevel isolationLevel, CancellationToken cancellationToken)
    {
        await Task.Yield();
        return BeginDbTransaction(isolationLevel);
    }
}

public class SqlCapturingInterceptor : DbCommandInterceptor
{
    public List<string> CapturedCommands { get; } = new();

    public override InterceptionResult<DbDataReader> ReaderExecuting(DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result)
    { CapturedCommands.Add(command.CommandText); return base.ReaderExecuting(command, eventData, result); }

    public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
    { CapturedCommands.Add(command.CommandText); return base.ReaderExecutingAsync(command, eventData, result, cancellationToken); }

    public override InterceptionResult<int> NonQueryExecuting(DbCommand command, CommandEventData eventData, InterceptionResult<int> result)
    { CapturedCommands.Add(command.CommandText); return base.NonQueryExecuting(command, eventData, result); }

    public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    { CapturedCommands.Add(command.CommandText); return base.NonQueryExecutingAsync(command, eventData, result, cancellationToken); }
}
