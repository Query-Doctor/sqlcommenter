using System.Runtime.CompilerServices;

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
    public void NoAppFrameIsNoCaller()
    {
        Assert.Null(CallerFinder.Find([Library("Microsoft.EntityFrameworkCore"), Library("System.Private.CoreLib")]));
    }

    [Fact]
    public void FindsThisLineOnTheRealStack()
    {
        var line = CurrentLine() + 1;
        var frame = CallerFinder.Find(maxDepth: 30);

        Assert.Equal(CurrentFile(), frame?.File);
        Assert.Equal(line, frame?.Line);
        Assert.True(frame?.Column > 0);
    }

    private static int CurrentLine([CallerLineNumber] int line = 0) => line;

    private static string CurrentFile([CallerFilePath] string file = "") => file;
}
