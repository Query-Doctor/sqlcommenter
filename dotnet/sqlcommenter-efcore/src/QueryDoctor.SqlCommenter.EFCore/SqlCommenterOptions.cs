namespace QueryDoctor.SqlCommenter.EFCore;

/// <summary>
/// Configuration options for the SQLCommenter interceptor.
/// </summary>
public class SqlCommenterOptions
{
    /// <summary>
    /// Whether SQLCommenter tagging is enabled. Default: true.
    /// </summary>
    public bool Enabled { get; set; } = true;

    /// <summary>
    /// Whether to inspect the call stack for caller information
    /// when no explicit context is set. Default: true.
    /// </summary>
    public bool EnableStackInspection { get; set; } = true;

    /// <summary>
    /// Maximum number of stack frames, counted from the interceptor, searched for the
    /// application's frame. EF Core alone can put more than 40 frames above it, as in an async
    /// SaveChanges. Default: 100.
    /// </summary>
    public int MaxStackDepth { get; set; } = 100;

    /// <summary>
    /// Whether to include the EF Core framework version in comments.
    /// Default: true.
    /// </summary>
    public bool IncludeFrameworkVersion { get; set; } = true;
}
