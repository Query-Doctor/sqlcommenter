<?php

namespace QueryDoctor\SqlCommenter\Doctrine;

final class SqlCommenter
{
    public static function tag(string $sql): string
    {
        if (Comments::alreadyHasTrailingComment($sql)) {
            return $sql;
        }
        $tags = ['db_driver' => 'doctrine'];
        $caller = CallerFinder::find();
        if ($caller !== null) {
            $tags['file'] = $caller->file;
            if ($caller->funcName !== null) {
                $tags['func_name'] = $caller->funcName;
            }
        }
        return Comments::append($sql, Comments::serialize($tags));
    }
}
