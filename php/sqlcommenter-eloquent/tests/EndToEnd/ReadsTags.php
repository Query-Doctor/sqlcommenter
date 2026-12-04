<?php

namespace QueryDoctor\SqlCommenter\Eloquent\Tests\EndToEnd;

/** Query Doctor's reading of the comment Postgres stored. */
trait ReadsTags
{
    /** The analyzer's reading of a trailing SQLCommenter comment (core/src/sql/analyzer.ts). */
    private static function readTags(string $queryText): array
    {
        $end = rtrim(rtrim(rtrim($queryText), ';'));
        self::assertStringEndsWith('*/', $end, $queryText);
        $body = trim(substr($end, strrpos($end, '/*') + 2, -2));
        $tags = [];
        foreach (explode(',', $body) as $pair) {
            [$key, $value] = explode('=', $pair);
            $tags[rawurldecode(str_replace("\\'", "'", $key))] =
                rawurldecode(str_replace("\\'", "'", trim($value, "'")));
        }
        return $tags;
    }

    /** Query Doctor's `callerPath`, plus the line it strips off. */
    private static function callSite(string $fileTag): array
    {
        $first = trim(explode(';', $fileTag)[0]);
        preg_match('/:(\d+)(?::\d+)?$/', $first, $match, PREG_OFFSET_CAPTURE);
        return [substr($first, 0, $match[0][1]), (int) $match[1][0]];
    }
}
