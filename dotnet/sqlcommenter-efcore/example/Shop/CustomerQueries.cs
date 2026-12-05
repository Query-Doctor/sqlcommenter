using System.Runtime.CompilerServices;
using Microsoft.EntityFrameworkCore;

namespace Shop;

/// <summary>Application code, outside the test project, that queries through EF Core.</summary>
public static class CustomerQueries
{
    public static string SourceFile => ThisFile();

    /// <returns>The customers' names, and the line that queried them.</returns>
    public static async Task<(IReadOnlyList<string> Names, int Line)> NamesAsync(ShopContext db)
    {
        var line = Line() + 1;
        var names = await db.Customers.OrderBy(c => c.Id).Select(c => c.Name).ToListAsync();
        return (names, line);
    }

    private static int Line([CallerLineNumber] int line = 0) => line;

    private static string ThisFile([CallerFilePath] string file = "") => file;
}
