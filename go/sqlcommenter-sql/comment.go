// Package sqlcommenter tags every statement sent through a database/sql driver
// with the application function that issued it, as a trailing SQL comment:
//
//	SELECT 1/*db_driver='database%2Fsql',file='handlers%2Fusers.go%3A42',func_name='handlers.(*Server).GetUser'*/
//
// The comment format matches the Node sqlcommenter packages byte for byte.
package sqlcommenter

import (
	"sort"
	"strings"
	"unicode"
)

// encodeURIComponent matches JavaScript's encodeURIComponent: every byte of the
// UTF-8 encoding is percent-encoded with uppercase hex, except A-Z a-z 0-9 and
// - _ . ! ~ * ' ( ). url.QueryEscape differs (space becomes +, and it escapes
// ! ' ( ) *), which the reader would decode wrongly.
func encodeURIComponent(s string) string {
	const hex = "0123456789ABCDEF"
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		if unreserved(c) {
			b.WriteByte(c)
			continue
		}
		b.WriteByte('%')
		b.WriteByte(hex[c>>4])
		b.WriteByte(hex[c&0x0F])
	}
	return b.String()
}

func unreserved(c byte) bool {
	switch {
	case 'A' <= c && c <= 'Z', 'a' <= c && c <= 'z', '0' <= c && c <= '9':
		return true
	}
	switch c {
	case '-', '_', '.', '!', '~', '*', '\'', '(', ')':
		return true
	}
	return false
}

func escapeMeta(s string) string {
	return strings.ReplaceAll(s, "'", `\'`)
}

// serializeTags renders tags as /*k='v',...*/ with the pairs sorted. The Node
// reference sorts with localeCompare; byte order gives the same result for the
// fixed lowercase keys this package writes (db_driver, file, func_name).
func serializeTags(tags [][2]string) string {
	if len(tags) == 0 {
		return ""
	}
	parts := make([]string, 0, len(tags))
	for _, t := range tags {
		parts = append(parts, escapeMeta(encodeURIComponent(t[0]))+"='"+escapeMeta(encodeURIComponent(t[1]))+"'")
	}
	sort.Strings(parts)
	return "/*" + strings.Join(parts, ",") + "*/"
}

func trimEnd(s string) string {
	return strings.TrimRightFunc(s, unicode.IsSpace)
}

// hasTrailingComment reports whether the statement already ends with a comment,
// optionally followed by ';'. Only the end counts: an optimizer hint at the
// start or a "*/" inside a string literal is not a tag comment.
func hasTrailingComment(sql string) bool {
	end := trimEnd(sql)
	if strings.HasSuffix(end, ";") {
		end = trimEnd(end[:len(end)-1])
	}
	return strings.HasSuffix(end, "*/")
}

// appendComment puts the comment at the end of the statement, before a
// trailing ';' if there is one: pg_stat_statements drops a comment that
// follows the ';'.
func appendComment(sql, comment string) string {
	end := trimEnd(sql)
	if !strings.HasSuffix(end, ";") {
		return sql + comment
	}
	return trimEnd(end[:len(end)-1]) + comment + ";"
}
