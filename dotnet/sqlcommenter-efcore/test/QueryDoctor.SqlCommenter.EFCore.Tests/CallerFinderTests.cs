using System.Runtime.CompilerServices;
using Microsoft.EntityFrameworkCore.Storage;

namespace QueryDoctor.SqlCommenter.EFCore.Tests;

public class CallerFinderTests
{
    private static CallerFinder.Frame App(string type, string method, string? file = "/app/Orders.cs", int line = 12, int column = 9) =>
        new("Shop", type, method, file, line, column);

    private static CallerFinder.Frame Library(string assembly) =>
        new(assembly, "Internal", "Run", "/_/src/Internal.cs", 1, 1);

    [Fact]
    public void SkipsEfCoreItsProvidersTheDriverTheRuntimeTheHostAndThisPackage()
    {
        var frame = CallerFinder.Find(
        [
            Library("QueryDoctor.SqlCommenter.EFCore"),
            Library("Microsoft.EntityFrameworkCore.Relational"),
            Library("Npgsql.EntityFrameworkCore.PostgreSQL"),
            Library("Pomelo.EntityFrameworkCore.MySql"),
            Library("EFCore.BulkExtensions"),
            Library("Npgsql"),
            Library("MySqlConnector"),
            Library("Microsoft.Data.SqlClient"),
            Library("System.Private.CoreLib"),
            Library("System.Linq"),
            Library("Microsoft.AspNetCore.Mvc.Core"),
            App("OrderQueries", "List"),
        ]);

        Assert.Equal("OrderQueries", frame?.Type);
    }

    [Fact]
    public void SkipsLazyLoadingProxies()
    {
        var frame = CallerFinder.Find(
        [
            Library("DynamicProxyGenAssembly2"),
            Library("Castle.Core"),
            App("OrderQueries", "List"),
        ]);

        Assert.Equal("OrderQueries", frame?.Type);
    }

    [Theory]
    [InlineData("QueryDoctor.SqlCommenter.EFCore.Tests")]
    [InlineData("SystemsCo.Orders")]
    [InlineData("NpgsqlTools")]
    [InlineData("Shop.EntityFrameworkCore")]
    public void AnAssemblyThatOnlySharesAPrefixIsApp(string assembly)
    {
        var frame = CallerFinder.Find([new(assembly, "OrderQueries", "List", "/app/Orders.cs", 3, 0)]);

        Assert.Equal(assembly, frame?.Assembly);
    }

    [Fact]
    public void SkipsDynamicMethodsThatHaveNoType()
    {
        var frame = CallerFinder.Find([new(null, null, "lambda_method", null, 0, 0), App("OrderQueries", "List")]);

        Assert.Equal("OrderQueries", frame?.Type);
    }

    [Fact]
    public void WithViaTheAppFrameCountsOnlyAfterThatTypeRan()
    {
        var command = new CallerFinder.Frame(
            "Microsoft.EntityFrameworkCore.Relational", "RelationalCommand", "ExecuteReaderAsync", null, 0, 0,
            typeof(RelationalCommand).GetMethod(nameof(RelationalCommand.ExecuteReaderAsync)));
        var via = typeof(RelationalCommand);

        Assert.Equal("OrderQueries", CallerFinder.Find([Library("Npgsql"), command, App("OrderQueries", "List")], via)?.Type);
        Assert.Null(CallerFinder.Find([Library("Npgsql"), App("OrderQueries", "List"), command], via));
    }

    [Fact]
    public void NoAppFrameIsNoCaller()
    {
        Assert.Null(CallerFinder.Find([Library("Microsoft.EntityFrameworkCore"), Library("System.Private.CoreLib")]));
    }

    [Theory]
    [InlineData("OrderQueries", "List", "OrderQueries.List")]
    [InlineData("OrderQueries+<ListAsync>d__3", "MoveNext", "OrderQueries.ListAsync")]
    [InlineData("OrderQueries+<Stream>d__4", "MoveNext", "OrderQueries.Stream")]
    [InlineData("OrderQueries", "<List>g__Load|2_0", "OrderQueries.Load")]
    [InlineData("OrderQueries+<<List>g__Load|2_0>d", "MoveNext", "OrderQueries.Load")]
    [InlineData("Repository`1", "List", "Repository.List")]
    [InlineData("Repository`1+<ListAsync>d__1", "MoveNext", "Repository.ListAsync")]
    [InlineData("Outer+Inner", "Run", "Outer.Inner.Run")]
    [InlineData("OrderQueries", "<List>b__2_0", "OrderQueries.List")]
    [InlineData("OrderQueries+<>c", "<List>b__2_0", "OrderQueries.List")]
    [InlineData("OrderQueries+<>c__DisplayClass2_0", "<List>b__0", "OrderQueries.List")]
    [InlineData("OrderQueries+<>c+<<List>b__2_0>d", "MoveNext", "OrderQueries.List")]
    [InlineData("OrderQueries+<>c__DisplayClass2_0", "<<List>b__0>g__Load|1", "OrderQueries.Load")]
    [InlineData("Program", "<Main>$", null)]
    [InlineData("Program+<<Main>$>d__0", "MoveNext", null)]
    [InlineData("Program+<>c", "<<Main>$>b__0_0", null)]
    public void NamesTheMethodAsWritten(string type, string method, string? expected)
    {
        Assert.Equal(expected, CallerFinder.FuncName(type, method));
    }

    [Fact]
    public void FindsThisLineOnTheRealStack()
    {
        var line = CurrentLine() + 1;
        var frame = CallerFinder.Find(maxDepth: 30);

        Assert.Equal(CurrentFile(), frame?.File);
        Assert.Equal(line, frame?.Line);
        Assert.True(frame?.Column > 0);
        Assert.Equal("CallerFinderTests.FindsThisLineOnTheRealStack", CallerFinder.FuncName(frame!.Value.Type!, frame.Value.Method));
    }

    private static int CurrentLine([CallerLineNumber] int line = 0) => line;

    private static string CurrentFile([CallerFilePath] string file = "") => file;
}
