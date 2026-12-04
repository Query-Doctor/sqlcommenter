using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;

namespace QueryDoctor.SqlCommenter.EFCore;

/// <summary>Finds the application code that issued a statement.</summary>
internal static class CallerFinder
{
    /// <summary>
    /// One stack frame. <c>Type</c> is the declaring type and the types it is nested in,
    /// outermost first, joined by <c>+</c>; it is null for a dynamic method.
    /// </summary>
    internal readonly record struct Frame(
        string? Assembly, string? Type, string Method, string? File, int Line, int Column, MethodBase? Source = null);

    // EF Core and the runtime and web frameworks (Microsoft, System), database providers and
    // their drivers, EFCore.* extensions, and the types lazy-loading proxies generate. Matching
    // any name with an EntityFrameworkCore segment would also skip an app's own data project,
    // which is often named that way.
    private static readonly string[] LibraryAssemblies =
    [
        "Microsoft", "System", "mscorlib", "netstandard",
        "Npgsql", "Pomelo", "MySqlConnector", "MySql", "Oracle", "FirebirdSql", "IBM", "SQLitePCLRaw",
        "EFCore", "Castle.Core", "DynamicProxyGenAssembly2",
    ];

    private static readonly string OwnAssembly = typeof(CallerFinder).Assembly.GetName().Name!;

    private static readonly ConditionalWeakTable<Assembly, string> AssemblyNames = new();

    public static Frame? Find(int maxDepth) =>
        Find(new StackTrace(fNeedFileInfo: true).GetFrames().Take(maxDepth).Select(ToFrame));

    public static Frame? Find(IEnumerable<Frame> frames)
    {
        foreach (var frame in frames)
        {
            // A frame with no type is a dynamic method, such as a query shaper EF Core compiled.
            if (frame.Assembly is null || frame.Type is null || IsLibrary(frame.Assembly)) continue;
            // The first app frame is the call site even when it has no file: a deeper frame
            // that has one is the code that called the call site, which would mislead.
            return frame;
        }
        return null;
    }

    private static bool IsLibrary(string assembly)
    {
        if (assembly == OwnAssembly) return true;
        foreach (var library in LibraryAssemblies)
        {
            if (assembly == library
                || (assembly.StartsWith(library, StringComparison.Ordinal)
                    && assembly.Length > library.Length
                    && assembly[library.Length] == '.'))
            {
                return true;
            }
        }
        return false;
    }

    private static Frame ToFrame(StackFrame frame)
    {
        var method = frame.GetMethod();
        var type = method?.DeclaringType;
        if (method is null || type is null) return new Frame(null, null, method?.Name ?? "", null, 0, 0);
        return new Frame(
            AssemblyNames.GetValue(type.Assembly, a => a.GetName().Name ?? ""),
            NestedName(type),
            method.Name,
            frame.GetFileName(),
            frame.GetFileLineNumber(),
            frame.GetFileColumnNumber(),
            method);
    }

    private static string NestedName(Type type)
    {
        var name = type.Name;
        for (var outer = type.DeclaringType; outer is not null; outer = outer.DeclaringType)
        {
            name = outer.Name + "+" + name;
        }
        return name;
    }
}
