using System.Data.Common;
using System.Runtime.CompilerServices;
using Dapper;

namespace Shop;

/// <summary>Application code, outside the test project, that queries through Dapper.</summary>
public static class OrderQueries
{
    public static string SourceFile => ThisFile();

    /// <returns>The customers' names, and the line that queried them.</returns>
    public static async Task<(IReadOnlyList<string> Names, int Line)> CustomerNamesAsync(DbConnection connection)
    {
        var line = Line() + 1;
        var names = await connection.QueryAsync<string>("SELECT name AS m_shop_names FROM sqlc_customer ORDER BY id");
        return (names.ToList(), line);
    }

    private static int Line([CallerLineNumber] int line = 0) => line;

    private static string ThisFile([CallerFilePath] string file = "") => file;
}
