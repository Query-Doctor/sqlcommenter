using System.Text;

namespace QueryDoctor.SqlCommenter.EFCore;

/// <summary>
/// Places a comment on each statement of a command. SaveChanges sends its writes as one command
/// of several statements; Npgsql sends each one on its own, and pg_stat_statements records each
/// on its own, keeping the first text it sees. A comment on the last statement alone would leave
/// the others with no call site.
/// </summary>
internal static class Statements
{
    /// <summary>
    /// <paramref name="sql"/> with <paramref name="comment"/> on every statement that does not
    /// already end in a comment. When the text holds anything this reader cannot place with
    /// certainty, only the last statement gets the comment: a comment put inside a string
    /// literal would change the data.
    /// </summary>
    public static string Append(string sql, string comment)
    {
        var ends = StatementEnds(sql);
        if (ends is null || !HasSeveral(sql, ends)) return AppendToLast(sql, comment);

        var output = new StringBuilder(sql.Length + (comment.Length + 1) * (ends.Count + 1));
        var start = 0;
        foreach (var end in ends)
        {
            // Before the `;`, after any newline: a `--` comment ending the statement would
            // otherwise swallow the comment and the `;`.
            var body = sql[start..end].TrimEnd(' ', '\t');
            output.Append(body);
            if (body.Trim().Length > 0 && !EndsWithComment(body)) output.Append(' ').Append(comment);
            output.Append(';');
            start = end + 1;
        }
        var rest = sql[start..];
        output.Append(rest.Trim().Length > 0 ? AppendToLast(rest, comment) : rest);
        return output.ToString();
    }

    /// <summary>
    /// Readers take only the last comment, so ours would hide one already at the end. A comment
    /// elsewhere, such as an optimizer hint or a TagWith line, is not tags and stays.
    /// </summary>
    public static bool EndsWithComment(string sql)
    {
        var end = sql.TrimEnd();
        if (end.EndsWith(';')) end = end[..^1].TrimEnd();
        return end.EndsWith("*/", StringComparison.Ordinal);
    }

    /// <summary>Keeps a trailing <c>;</c> last: Postgres records a statement without a comment that follows it.</summary>
    private static string AppendToLast(string sql, string comment)
    {
        if (EndsWithComment(sql)) return sql;
        var end = sql.TrimEnd();
        if (!end.EndsWith(';')) return $"{sql} {comment}";
        return $"{end[..^1].TrimEnd()} {comment};";
    }

    private static bool HasSeveral(string sql, List<int> ends)
    {
        var statements = 0;
        var start = 0;
        foreach (var end in ends.Append(sql.Length))
        {
            if (sql[start..end].Trim().Length > 0) statements++;
            start = Math.Min(end + 1, sql.Length);
        }
        return statements > 1;
    }

    /// <summary>
    /// The index of every <c>;</c> that ends a statement, skipping those in string literals,
    /// quoted identifiers, comments and dollar-quoted bodies. Null when the text holds a
    /// backslash in a quoted run (an escape in some dialects and settings, not in others), a
    /// <c>[</c> (SQL Server quotes identifiers with it), an Oracle <c>q'</c> literal, or a quote
    /// or comment left open.
    /// </summary>
    private static List<int>? StatementEnds(string sql)
    {
        var ends = new List<int>();
        var i = 0;
        while (i < sql.Length)
        {
            var c = sql[i];
            var next = i + 1 < sql.Length ? sql[i + 1] : '\0';
            switch (c)
            {
                case ';':
                    ends.Add(i);
                    i++;
                    break;
                case '\'' when i > 0 && sql[i - 1] is 'q' or 'Q' && (i < 2 || !IsWordChar(sql[i - 2])):
                case '[':
                    return null;
                case '\'' or '"' or '`':
                    i = SkipQuoted(sql, i);
                    if (i < 0) return null;
                    break;
                case '-' when next == '-':
                    i = sql.IndexOf('\n', i);
                    if (i < 0) i = sql.Length;
                    break;
                case '/' when next == '*':
                    i = SkipBlockComment(sql, i);
                    if (i < 0) return null;
                    break;
                case '$' when i == 0 || !IsWordChar(sql[i - 1]):
                    i = SkipDollarQuoted(sql, i);
                    if (i < 0) return null;
                    break;
                default:
                    i++;
                    break;
            }
        }
        return ends;
    }

    /// <returns>The index after the closing quote, or -1.</returns>
    private static int SkipQuoted(string sql, int open)
    {
        var quote = sql[open];
        for (var i = open + 1; i < sql.Length; i++)
        {
            if (sql[i] == '\\') return -1;
            if (sql[i] != quote) continue;
            // A doubled quote stands for one inside the literal.
            if (i + 1 < sql.Length && sql[i + 1] == quote) i++;
            else return i + 1;
        }
        return -1;
    }

    /// <returns>The index after the comment, or -1. Postgres nests block comments.</returns>
    private static int SkipBlockComment(string sql, int open)
    {
        var depth = 0;
        for (var i = open; i + 1 < sql.Length; i++)
        {
            if (sql[i] == '/' && sql[i + 1] == '*')
            {
                depth++;
                i++;
            }
            else if (sql[i] == '*' && sql[i + 1] == '/')
            {
                depth--;
                i++;
                if (depth == 0) return i + 1;
            }
        }
        return -1;
    }

    /// <returns>
    /// The index after a <c>$tag$ … $tag$</c> body, the index after the <c>$</c> when it opens
    /// none (a <c>$1</c> parameter), or -1 when the body is left open.
    /// </returns>
    private static int SkipDollarQuoted(string sql, int open)
    {
        var i = open + 1;
        if (i < sql.Length && (char.IsLetter(sql[i]) || sql[i] == '_'))
        {
            while (i < sql.Length && (char.IsLetterOrDigit(sql[i]) || sql[i] == '_')) i++;
        }
        if (i >= sql.Length || sql[i] != '$') return open + 1;
        var tag = sql[open..(i + 1)];
        var close = sql.IndexOf(tag, i + 1, StringComparison.Ordinal);
        return close < 0 ? -1 : close + tag.Length;
    }

    private static bool IsWordChar(char c) => char.IsLetterOrDigit(c) || c is '_' or '$';
}
