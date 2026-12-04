<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Tests\Unit;

use PHPUnit\Framework\TestCase;
use QueryDoctor\SqlCommenter\Eloquent\Comments;

final class CommentsTest extends TestCase
{
    public function testNoTagsIsNoComment(): void
    {
        $this->assertSame('', Comments::serialize([]));
    }

    public function testTagsAreSortedAndQuoted(): void
    {
        $this->assertSame(
            "/*db_driver='eloquent',file='a'*/",
            Comments::serialize(['file' => 'a', 'db_driver' => 'eloquent']),
        );
    }

    public function testValuesAreEncodedLikeEncodeUriComponent(): void
    {
        // encodeURIComponent leaves A-Z a-z 0-9 - _ . ! ~ * ' ( ) as they are.
        $this->assertSame(
            "/*file='%2Fapp%2Fsrc%2Fa%20b.php%3A12%2Cx%3Dy!~*()%3F'*/",
            Comments::serialize(['file' => '/app/src/a b.php:12,x=y!~*()?']),
        );
    }

    public function testAQuoteIsEscapedAfterEncoding(): void
    {
        $this->assertSame("/*func_name='it\\'s'*/", Comments::serialize(['func_name' => "it's"]));
    }

    public function testNonAsciiIsUtf8PercentEncoded(): void
    {
        $this->assertSame("/*file='%2F%C3%A9.php'*/", Comments::serialize(['file' => '/é.php']));
    }

    public function testTheCommentGoesBeforeATrailingSemicolon(): void
    {
        $this->assertSame("SELECT 1/*a='b'*/;", Comments::append("SELECT 1 ;  ", "/*a='b'*/"));
    }

    public function testTheCommentIsAppendedWhenThereIsNoSemicolon(): void
    {
        $this->assertSame("SELECT 1/*a='b'*/", Comments::append('SELECT 1', "/*a='b'*/"));
    }

    public function testOnlyATrailingCommentCountsAsAlreadyTagged(): void
    {
        $this->assertTrue(Comments::alreadyHasTrailingComment("SELECT 1 /*a='b'*/"));
        $this->assertTrue(Comments::alreadyHasTrailingComment("SELECT 1 /*a='b'*/ ;"));
        $this->assertFalse(Comments::alreadyHasTrailingComment('SELECT /*+ SeqScan(t) */ 1'));
        $this->assertFalse(Comments::alreadyHasTrailingComment("SELECT '*/' AS x"));
    }
}
