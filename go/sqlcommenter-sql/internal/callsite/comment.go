package callsite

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
		parts = append(parts, pair(t[0], t[1]))
	}
	sort.Strings(parts)
	return "/*" + strings.Join(parts, ",") + "*/"
}

func pair(key, value string) string {
	return escapeMeta(encodeURIComponent(key)) + "='" + escapeMeta(encodeURIComponent(value)) + "'"
}

// withRequest adds a request's route and method to a comment from
// serializeTags. Both keys sort after every key a Resolver writes
// (db_driver, file, func_name), so they are appended, and the comment cached
// per call site is reused rather than rebuilt. Without a route neither is
// added: a method alone names no route.
func withRequest(comment, route, method string) string {
	if route == "" {
		return comment
	}
	extra := ""
	if method != "" {
		extra = "," + pair("method", method)
	}
	extra += "," + pair("route", route)
	return comment[:len(comment)-len("*/")] + extra + "*/"
}

func trimEnd(s string) string {
	return strings.TrimRightFunc(s, unicode.IsSpace)
}

// HasTrailingComment reports whether the statement already ends with a comment,
// optionally followed by ';'. Only the end counts: an optimizer hint at the
// start or a "*/" inside a string literal is not a tag comment.
func HasTrailingComment(sql string) bool {
	end := trimEnd(sql)
	if strings.HasSuffix(end, ";") {
		end = trimEnd(end[:len(end)-1])
	}
	return strings.HasSuffix(end, "*/")
}

// AppendComment puts the comment at the end of the statement, before a
// trailing ';' if there is one: pg_stat_statements drops a comment that
// follows the ';'.
func AppendComment(sql, comment string) string {
	end := trimEnd(sql)
	if !strings.HasSuffix(end, ";") {
		return sql + comment
	}
	return trimEnd(end[:len(end)-1]) + comment + ";"
}
