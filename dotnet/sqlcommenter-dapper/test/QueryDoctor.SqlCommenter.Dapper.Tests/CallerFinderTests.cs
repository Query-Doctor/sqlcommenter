using System.Runtime.CompilerServices;

namespace QueryDoctor.SqlCommenter.Dapper.Tests;

public class CallerFinderTests
{
    private static CallerFinder.Frame App(string type, string method, string? file = "/app/Orders.cs", int line = 12, int column = 9) =>
        new("Shop", type, method, file, line, column);

    private static CallerFinder.Frame Library(string assembly) =>
        new(assembly, "Internal", "Run", "/_/src/Internal.cs", 1, 1);

    [Fact]
    public void SkipsDapperTheDriverTheRuntimeTheHostAndThisPackage()
    {
        var caller = CallerFinder.Find(
        [
            Library("QueryDoctor.SqlCommenter.Dapper"),
            Library("System.Data.Common"),
            Library("Dapper"),
            Library("Dapper.Contrib"),
            Library("Npgsql"),
            Library("System.Private.CoreLib"),
            Library("System"),
            Library("Microsoft.Extensions.Hosting"),
            App("OrderQueries", "List"),
        ]);

        Assert.Equal(new CallerFinder.Caller("/app/Orders.cs:12:9", "OrderQueries.List"), caller);
    }

    [Theory]
    [InlineData("DapperApp")]
    [InlineData("SystemsCo.Orders")]
    [InlineData("QueryDoctor.SqlCommenter.Dapper.Tests")]
    public void AnAssemblyThatOnlySharesAPrefixIsApp(string assembly)
    {
        var caller = CallerFinder.Find([new(assembly, "OrderQueries", "List", "/app/Orders.cs", 3, 0)]);

        Assert.Equal("/app/Orders.cs:3", caller?.File);
    }

    [Fact]
    public void SkipsDynamicMethodsThatHaveNoType()
    {
        var caller = CallerFinder.Find([new(null, null, "Deserialize", null, 0, 0), App("OrderQueries", "List")]);

        Assert.Equal("OrderQueries.List", caller?.FuncName);
    }

    [Fact]
    public void WritesWindowsPathsWithForwardSlashes()
    {
        var caller = CallerFinder.Find([App("OrderQueries", "List", file: @"C:\src\Shop\Orders.cs")]);

        Assert.Equal("C:/src/Shop/Orders.cs:12:9", caller?.File);
    }

    [Fact]
    public void WithoutSymbolsTheFirstAppFrameStillNamesTheMethod()
    {
        // No PDB: no file. A deeper frame that has one is not the call site, so it is not used.
        var caller = CallerFinder.Find(
        [
            App("OrderQueries", "List", file: null, line: 0, column: 0),
            App("OrdersController", "Index"),
        ]);

        Assert.Equal(new CallerFinder.Caller(null, "OrderQueries.List"), caller);
    }

    [Fact]
    public void AHiddenLineIsNoFile()
    {
        var caller = CallerFinder.Find([App("OrderQueries", "List", line: 0)]);

        Assert.Equal(new CallerFinder.Caller(null, "OrderQueries.List"), caller);
    }

    [Fact]
    public void NoAppFrameIsNoCaller()
    {
        Assert.Null(CallerFinder.Find([Library("Dapper"), Library("System.Private.CoreLib")]));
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
        var caller = CallerFinder.Find();

        Assert.NotNull(caller);
        Assert.StartsWith(CurrentFile() + ":" + line + ":", caller.File);
        Assert.Equal("CallerFinderTests.FindsThisLineOnTheRealStack", caller.FuncName);
    }

    [Fact]
    public async Task FindsTheLineInAnAsyncMethodAfterItResumed()
    {
        await Task.Yield();
        var line = CurrentLine() + 1;
        var caller = CallerFinder.Find();

        Assert.StartsWith(CurrentFile() + ":" + line + ":", caller?.File);
        Assert.Equal("CallerFinderTests.FindsTheLineInAnAsyncMethodAfterItResumed", caller?.FuncName);
    }

    [Fact]
    public void NamesALambdaAfterTheMethodHoldingItOnTheRealStack()
    {
        // SPEC.md 2.2: a closure is named after the function that holds it.
        Func<CallerFinder.Caller?> find = () => CallerFinder.Find();

        Assert.Equal("CallerFinderTests.NamesALambdaAfterTheMethodHoldingItOnTheRealStack", find()?.FuncName);
    }

    private static int CurrentLine([CallerLineNumber] int line = 0) => line;

    private static string CurrentFile([CallerFilePath] string file = "") => file;
}
