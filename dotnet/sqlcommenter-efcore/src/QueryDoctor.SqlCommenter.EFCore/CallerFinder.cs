using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text.RegularExpressions;

namespace QueryDoctor.SqlCommenter.EFCore;

/// <summary>Finds the application code that issued a statement.</summary>
internal static partial class CallerFinder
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

    public static Frame? Find(int maxDepth, Type? via = null) =>
        Find(new StackTrace(fNeedFileInfo: true).GetFrames().Take(maxDepth).Select(ToFrame), via);

    /// <param name="frames">The stack, innermost frame first.</param>
    /// <param name="via">
    /// When set, the app frame counts only if a method of this type, or of a type nested in it,
    /// ran between it and the top of the stack.
    /// </param>
    public static Frame? Find(IEnumerable<Frame> frames, Type? via = null)
    {
        var passedVia = via is null;
        foreach (var frame in frames)
        {
            if (!passedVia && IsIn(frame, via!)) passedVia = true;
            // A frame with no type is a dynamic method, such as a query shaper EF Core compiled.
            if (frame.Assembly is null || frame.Type is null || IsLibrary(frame.Assembly)) continue;
            // The first app frame is the call site even when it has no file: a deeper frame
            // that has one is the code that called the call site, which would mislead.
            return passedVia ? frame : null;
        }
        return null;
    }

    private static bool IsIn(Frame frame, Type type)
    {
        for (var declaring = frame.Source?.DeclaringType; declaring is not null; declaring = declaring.DeclaringType)
        {
            if (type.IsAssignableFrom(declaring)) return true;
        }
        return false;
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

    /// <summary>
    /// <c>SimpleClassName.Method</c> as written in source, from the names the C# compiler emits:
    /// an async or iterator method runs in <c>Outer+&lt;Method&gt;d__N.MoveNext</c>, a local function
    /// is <c>&lt;Method&gt;g__Local|N_N</c>, a lambda is <c>&lt;Method&gt;b__N_N</c>, possibly in a
    /// <c>&lt;&gt;c</c> or <c>&lt;&gt;c__DisplayClass</c> type, and top-level statements are
    /// <c>&lt;Main&gt;$</c>. A lambda is named after the method holding it, and a local function by
    /// its own name. Top-level statements have no name, so they get none.
    /// </summary>
    public static string? FuncName(string type, string method)
    {
        var types = type.Split('+').ToList();
        var name = method;
        var stateMachine = StateMachinePattern().Match(types[^1]);
        if (method == "MoveNext" && stateMachine.Success)
        {
            name = stateMachine.Groups[1].Value;
            types.RemoveAt(types.Count - 1);
        }

        var source = SourceName(name);
        if (source is null) return null;

        // `<>c` and `<>c__DisplayClass2_0` hold lambdas; `Repository`1` is generic.
        var classes = types.Where(t => !t.StartsWith('<')).Select(t => t.Split('`')[0]).ToList();
        return classes.Count == 0 ? source : string.Join(".", classes) + "." + source;
    }

    /// <summary>
    /// The function name of <paramref name="method"/>, the frame that called a method taking
    /// <c>[CallerMemberName]</c>. Null when that frame is not <paramref name="memberName"/>, its
    /// lambdas or its state machine: the JIT may have inlined the caller into its own caller.
    /// </summary>
    public static string? FuncName(MethodBase? method, string? memberName)
    {
        var type = method?.DeclaringType;
        if (method is null || type is null || string.IsNullOrEmpty(memberName)) return null;
        var marker = "<" + memberName + ">";
        if (method.Name != memberName && !method.Name.Contains(marker) && !type.Name.Contains(marker)) return null;
        return FuncName(NestedName(type), method.Name);
    }

    private static string? SourceName(string name)
    {
        while (true)
        {
            var localFunction = LocalFunctionPattern().Match(name);
            if (localFunction.Success) return localFunction.Groups[1].Value;
            var lambda = LambdaPattern().Match(name);
            if (!lambda.Success) return name.StartsWith('<') ? null : name;
            name = lambda.Groups[1].Value;
        }
    }

    [GeneratedRegex(@"^<(.+)>d(__\d+)?$")]
    private static partial Regex StateMachinePattern();

    [GeneratedRegex(@"^<.*>g__([^|]+)\|")]
    private static partial Regex LocalFunctionPattern();

    [GeneratedRegex(@"^<(.+)>b__[0-9_]+$")]
    private static partial Regex LambdaPattern();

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
