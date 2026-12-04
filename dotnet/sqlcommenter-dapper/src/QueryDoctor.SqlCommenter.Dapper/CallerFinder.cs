using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text.RegularExpressions;

namespace QueryDoctor.SqlCommenter.Dapper;

/// <summary>Finds the application code that issued a statement.</summary>
internal static partial class CallerFinder
{
    /// <summary>
    /// <c>File</c> is the source path, <c>:line</c> and <c>:column</c>, null without debug symbols.
    /// <c>FuncName</c> is <c>SimpleClassName.Method</c>, null at the top level.
    /// </summary>
    internal sealed record Caller(string? File, string? FuncName);

    /// <summary>
    /// One stack frame. <c>Type</c> is the declaring type and the types it is nested in,
    /// outermost first, joined by <c>+</c>; it is null for a dynamic method.
    /// </summary>
    internal readonly record struct Frame(string? Assembly, string? Type, string Method, string? File, int Line, int Column);

    // Dapper and its extensions, the ADO.NET driver, the runtime, and the hosting and web frameworks.
    private static readonly string[] LibraryAssemblies =
        ["Dapper", "Npgsql", "System", "Microsoft", "mscorlib", "netstandard"];

    private static readonly string OwnAssembly = typeof(CallerFinder).Assembly.GetName().Name!;

    private static readonly ConditionalWeakTable<Assembly, string> AssemblyNames = new();

    public static Caller? Find() => Find(new StackTrace(fNeedFileInfo: true).GetFrames().Select(ToFrame));

    public static Caller? Find(IEnumerable<Frame> frames)
    {
        foreach (var frame in frames)
        {
            // A frame with no type is a dynamic method, such as the row reader Dapper emits.
            if (frame.Assembly is null || frame.Type is null || IsLibrary(frame.Assembly)) continue;
            // The first app frame is the call site even when it has no file: a deeper frame
            // that has one is the code that called the call site, which would mislead.
            return new Caller(Location(frame), FuncName(frame.Type, frame.Method));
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

    private static string? Location(Frame frame)
    {
        // Line 0 is a hidden sequence point: compiler-generated code with no line of its own.
        if (frame.File is null || frame.Line <= 0) return null;
        var path = frame.File.Replace('\\', '/');
        return frame.Column > 0 ? $"{path}:{frame.Line}:{frame.Column}" : $"{path}:{frame.Line}";
    }

    /// <summary>
    /// The method as written in source, from the names the C# compiler emits: an async or
    /// iterator method runs in <c>Outer+&lt;Method&gt;d__N.MoveNext</c>, a local function is
    /// <c>&lt;Method&gt;g__Local|N_N</c>, a lambda is <c>&lt;Method&gt;b__N_N</c> and top-level
    /// statements are <c>&lt;Main&gt;$</c>. A lambda is named after the method holding it, as SPEC.md
    /// 2.2 asks; top-level statements have no name, so they get none.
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
            frame.GetFileColumnNumber());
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
