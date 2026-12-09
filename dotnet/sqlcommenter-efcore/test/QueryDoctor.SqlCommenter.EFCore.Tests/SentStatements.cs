using Microsoft.Extensions.Logging;
using Npgsql;

namespace QueryDoctor.SqlCommenter.EFCore.Tests;

/// <summary>One statement as Npgsql sent it, and the physical connection it went out on.</summary>
internal readonly record struct Sent(int Connector, string Text);

/// <summary>
/// The statements Npgsql reports sending, read from its command log. pg_stat_statements keeps the
/// first text per statement; this keeps every one, split the way the driver split its batches.
/// </summary>
internal sealed class SentStatements : ILoggerProvider
{
    private readonly List<Sent> _sent = [];
    private readonly ILoggerFactory _loggers;

    public SentStatements(string connectionString)
    {
        _loggers = LoggerFactory.Create(logging => logging.AddProvider(this).SetMinimumLevel(LogLevel.Debug));
        DataSource = new NpgsqlDataSourceBuilder(connectionString).UseLoggerFactory(_loggers).Build();
    }

    /// <summary>Connections whose statements are recorded.</summary>
    public NpgsqlDataSource DataSource { get; }

    /// <summary>The statements sent so far whose text contains <paramref name="text"/>.</summary>
    public IReadOnlyList<Sent> Containing(string text)
    {
        lock (_sent) return _sent.Where(sent => sent.Text.Contains(text, StringComparison.Ordinal)).ToList();
    }

    /// <summary>Forgets the statements sent so far.</summary>
    public void Clear()
    {
        lock (_sent) _sent.Clear();
    }

    public void Dispose()
    {
        DataSource.Dispose();
        _loggers.Dispose();
    }

    ILogger ILoggerProvider.CreateLogger(string categoryName) =>
        categoryName == "Npgsql.Command" ? new CommandLog(this) : Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance;

    private void Record(IEnumerable<KeyValuePair<string, object?>> state)
    {
        var values = state.ToDictionary(pair => pair.Key, pair => pair.Value);
        if (!values.TryGetValue("ConnectorId", out var connector) || connector is not int id) return;
        // A single command logs its text; a command Npgsql split into several statements logs the list.
        var statements = values.GetValueOrDefault("CommandText") is string text ? [text]
            : values.GetValueOrDefault("BatchCommands") as string[] ?? [];
        lock (_sent) _sent.AddRange(statements.Select(statement => new Sent(id, statement)));
    }

    private sealed class CommandLog(SentStatements owner) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            // Logged as the command goes out: "ExecutingCommand" and "ExecutingBatch".
            if (logLevel == LogLevel.Debug && eventId.Name is "ExecutingCommand" or "ExecutingBatch"
                && state is IEnumerable<KeyValuePair<string, object?>> values)
            {
                owner.Record(values);
            }
        }
    }
}
