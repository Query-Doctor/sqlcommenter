using System.Text;

namespace QueryDoctor.SqlCommenter.Dapper;

/// <summary>SQLCommenter serialization, byte for byte the same as the Node packages in this repository.</summary>
internal static class Comments
{
    private const string Hex = "0123456789ABCDEF";

    /// <summary>An empty value is left out: <c>key=''</c> tells a reader nothing.</summary>
    public static string Serialize(IReadOnlyCollection<KeyValuePair<string, string>> tags)
    {
        var pairs = tags.Where(tag => tag.Value.Length > 0).Select(tag => $"{Encode(tag.Key)}='{Encode(tag.Value)}'").ToList();
        if (pairs.Count == 0) return "";
        pairs.Sort(StringComparer.Ordinal);
        return "/*" + string.Join(",", pairs) + "*/";
    }

    /// <summary>Only a comment at the very end counts: an optimizer hint elsewhere is not our tags.</summary>
    public static bool AlreadyHasTrailingComment(string sql)
    {
        var end = sql.TrimEnd();
        if (end.EndsWith(';')) end = end[..^1].TrimEnd();
        return end.EndsWith("*/", StringComparison.Ordinal);
    }

    /// <summary>Keeps a trailing <c>;</c> last: pg_stat_statements drops a comment that follows it.</summary>
    public static string Append(string sql, string comment)
    {
        var end = sql.TrimEnd();
        if (!end.EndsWith(';')) return sql + comment;
        return end[..^1].TrimEnd() + comment + ";";
    }

    // The spec encodes first, then escapes `'` so the value can sit in single quotes.
    private static string Encode(string text) => EncodeUriComponent(text).Replace("'", "\\'");

    /// <summary>
    /// JavaScript's encodeURIComponent. Uri.EscapeDataString escapes <c>!*'()</c>, which
    /// encodeURIComponent leaves as they are.
    /// </summary>
    private static string EncodeUriComponent(string text)
    {
        var output = new StringBuilder(text.Length);
        foreach (var b in Encoding.UTF8.GetBytes(text))
        {
            var c = (char)b;
            if (char.IsAsciiLetterOrDigit(c) || "-_.!~*'()".Contains(c))
            {
                output.Append(c);
            }
            else
            {
                output.Append('%').Append(Hex[b >> 4]).Append(Hex[b & 0xF]);
            }
        }
        return output.ToString();
    }
}
