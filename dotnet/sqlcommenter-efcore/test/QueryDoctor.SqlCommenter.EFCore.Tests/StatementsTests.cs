namespace QueryDoctor.SqlCommenter.EFCore.Tests;

public class StatementsTests
{
    private const string C = "/*k='v'*/";

    [Theory]
    // The shape of a batched SaveChanges.
    [InlineData("UPDATE t SET a = @p0\nWHERE id = @p1;\nINSERT INTO t (a)\nVALUES (@p2)\nRETURNING id;\n",
        "UPDATE t SET a = @p0\nWHERE id = @p1 " + C + ";\nINSERT INTO t (a)\nVALUES (@p2)\nRETURNING id " + C + ";\n")]
    [InlineData("SELECT 1; SELECT 2", "SELECT 1 " + C + "; SELECT 2 " + C)]
    [InlineData("SELECT ';' AS a; SELECT 2", "SELECT ';' AS a " + C + "; SELECT 2 " + C)]
    [InlineData("SELECT 'it''s;' AS a; SELECT 2", "SELECT 'it''s;' AS a " + C + "; SELECT 2 " + C)]
    [InlineData("SELECT \"a;b\" FROM t; SELECT 2", "SELECT \"a;b\" FROM t " + C + "; SELECT 2 " + C)]
    [InlineData("SELECT 1 /* a; /* b; */ c; */; SELECT 2", "SELECT 1 /* a; /* b; */ c; */; SELECT 2 " + C)]
    [InlineData("SELECT $$a;b$$; SELECT $x$c;$$;d$x$", "SELECT $$a;b$$ " + C + "; SELECT $x$c;$$;d$x$ " + C)]
    [InlineData("SELECT $1; SELECT a$b FROM t", "SELECT $1 " + C + "; SELECT a$b FROM t " + C)]
    // A `--` comment ending a statement keeps its newline, so it swallows neither the comment nor the `;`.
    [InlineData("SELECT 1 -- one; two\n; SELECT 2", "SELECT 1 -- one; two\n " + C + "; SELECT 2 " + C)]
    [InlineData("SELECT 1 /*mine*/; SELECT 2", "SELECT 1 /*mine*/; SELECT 2 " + C)]
    [InlineData("SELECT 1;; SELECT 2;", "SELECT 1 " + C + ";; SELECT 2 " + C + ";")]
    public void EveryStatementGetsTheComment(string sql, string expected)
    {
        Assert.Equal(expected, Statements.Append(sql, C));
    }

    [Theory]
    // Whether a backslash escapes depends on the dialect and on standard_conforming_strings.
    [InlineData("SELECT 'a\\'; SELECT 2", "SELECT 'a\\'; SELECT 2 " + C)]
    [InlineData("SELECT E'it\\'s;'; SELECT 2", "SELECT E'it\\'s;'; SELECT 2 " + C)]
    // SQL Server quotes identifiers with brackets, and Oracle quotes literals with q'{...}'.
    [InlineData("SELECT [a;b] FROM t; SELECT 2", "SELECT [a;b] FROM t; SELECT 2 " + C)]
    [InlineData("SELECT q'{it's;}' FROM dual; SELECT 2", "SELECT q'{it's;}' FROM dual; SELECT 2 " + C)]
    [InlineData("SELECT 'open; SELECT 2", "SELECT 'open; SELECT 2 " + C)]
    [InlineData("SELECT $$open; SELECT 2", "SELECT $$open; SELECT 2 " + C)]
    public void TextItCannotReadWithCertaintyGetsTheCommentAtTheEndOnly(string sql, string expected)
    {
        Assert.Equal(expected, Statements.Append(sql, C));
    }

    [Theory]
    [InlineData("SELECT 1", "SELECT 1 " + C)]
    [InlineData("SELECT 1;\n", "SELECT 1 " + C + ";")]
    [InlineData("SELECT 1 /*mine*/;", "SELECT 1 /*mine*/;")]
    public void OneStatementIsTaggedAsBefore(string sql, string expected)
    {
        Assert.Equal(expected, Statements.Append(sql, C));
    }
}
