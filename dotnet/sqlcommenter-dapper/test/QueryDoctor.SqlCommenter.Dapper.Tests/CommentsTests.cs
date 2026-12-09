namespace QueryDoctor.SqlCommenter.Dapper.Tests;

public class CommentsTests
{
    [Fact]
    public void EncodesLikeEncodeUriComponentThenEscapesQuotes()
    {
        // Node: encodeURIComponent("it's (a)!*~ b/é:?%@$;").replace(/'/g, "\\'")
        var comment = Comments.Serialize([new("file", "it's (a)!*~ b/é:?%@$;")]);

        Assert.Equal(@"/*file='it\'s%20(a)!*~%20b%2F%C3%A9%3A%3F%25%40%24%3B'*/", comment);
    }

    [Fact]
    public void SortsPairsByKey()
    {
        var comment = Comments.Serialize(
        [
            new("func_name", "OrderQueries.List"),
            new("db_driver", "dapper"),
            new("file", "/app/OrderQueries.cs:12:9"),
        ]);

        Assert.Equal(
            "/*db_driver='dapper',file='%2Fapp%2FOrderQueries.cs%3A12%3A9',func_name='OrderQueries.List'*/",
            comment);
    }

    [Fact]
    public void NoTagsIsNoComment()
    {
        Assert.Equal("", Comments.Serialize([]));
    }

    [Fact]
    public void AnEmptyValueIsLeftOut()
    {
        Assert.Equal("/*db_driver='dapper'*/", Comments.Serialize([new("db_driver", "dapper"), new("method", "")]));
        Assert.Equal("", Comments.Serialize([new("route", "")]));
    }

    [Theory]
    [InlineData("SELECT 1", "SELECT 1/*c*/")]
    [InlineData("SELECT 1;", "SELECT 1/*c*/;")]
    [InlineData("SELECT 1 ;  \n", "SELECT 1/*c*/;")]
    [InlineData("SELECT 1; SELECT 2", "SELECT 1; SELECT 2/*c*/")]
    public void AppendsBeforeATrailingSemicolon(string sql, string expected)
    {
        Assert.Equal(expected, Comments.Append(sql, "/*c*/"));
    }

    [Theory]
    [InlineData("SELECT 1 /*mine*/", true)]
    [InlineData("SELECT 1 /*mine*/ ; ", true)]
    [InlineData("SELECT /*+ hint */ 1", false)]
    [InlineData("SELECT 1", false)]
    public void OnlyACommentAtTheVeryEndCounts(string sql, bool expected)
    {
        Assert.Equal(expected, Comments.AlreadyHasTrailingComment(sql));
    }
}
