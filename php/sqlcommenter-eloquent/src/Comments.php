<?php

namespace QueryDoctor\SqlCommenter\Eloquent;

/** SQLCommenter serialization, byte for byte the same as the Node packages in this repository. */
final class Comments
{
    /** @param array<string, string> $tags */
    public static function serialize(array $tags): string
    {
        $pairs = [];
        foreach ($tags as $key => $value) {
            $pairs[] = self::encode((string) $key) . "='" . self::encode((string) $value) . "'";
        }
        if ($pairs === []) {
            return '';
        }
        sort($pairs, SORT_STRING);
        return '/*' . implode(',', $pairs) . '*/';
    }

    /** Only a comment at the very end counts: an optimizer hint elsewhere is not our tags. */
    public static function alreadyHasTrailingComment(string $sql): bool
    {
        $end = rtrim($sql);
        if (str_ends_with($end, ';')) {
            $end = rtrim(substr($end, 0, -1));
        }
        return str_ends_with($end, '*/');
    }

    /** Keeps a trailing `;` last: pg_stat_statements drops a comment that follows it. */
    public static function append(string $sql, string $comment): string
    {
        $end = rtrim($sql);
        if (!str_ends_with($end, ';')) {
            return $sql . $comment;
        }
        return rtrim(substr($end, 0, -1)) . $comment . ';';
    }

    private static function encode(string $text): string
    {
        // rawurlencode escapes ! * ' ( ), which encodeURIComponent leaves as they are.
        $encoded = strtr(rawurlencode($text), ['%21' => '!', '%2A' => '*', '%27' => "'", '%28' => '(', '%29' => ')']);
        // The spec encodes first, then escapes `'` so the value can sit in single quotes.
        return str_replace("'", "\\'", $encoded);
    }
}
