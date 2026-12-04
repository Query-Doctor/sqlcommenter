package callsite

import "testing"

// Expected strings were produced by running the Node reference
// (sqlcommenter-drizzle/src/sqlcommenter.ts: serializeTags, appendComment,
// alreadyHasTrailingComment) on the same inputs.
func TestSerializeTagsMatchesNodeReference(t *testing.T) {
	cases := []struct{ value, want string }{
		{"plain", `/*db_driver='database%2Fsql',file='plain',func_name='plain'*/`},
		{"a b", `/*db_driver='database%2Fsql',file='a%20b',func_name='a%20b'*/`},
		{"it's", `/*db_driver='database%2Fsql',file='it\'s',func_name='it\'s'*/`},
		{"a*/b", `/*db_driver='database%2Fsql',file='a*%2Fb',func_name='a*%2Fb'*/`},
		{"café", `/*db_driver='database%2Fsql',file='caf%C3%A9',func_name='caf%C3%A9'*/`},
		{"a/b", `/*db_driver='database%2Fsql',file='a%2Fb',func_name='a%2Fb'*/`},
		{"100%", `/*db_driver='database%2Fsql',file='100%25',func_name='100%25'*/`},
		{"handlers.(*Server).GetUser", `/*db_driver='database%2Fsql',file='handlers.(*Server).GetUser',func_name='handlers.(*Server).GetUser'*/`},
		{"internal/x y.go:12", `/*db_driver='database%2Fsql',file='internal%2Fx%20y.go%3A12',func_name='internal%2Fx%20y.go%3A12'*/`},
		{"-_.!~*'()", `/*db_driver='database%2Fsql',file='-_.!~*\'()',func_name='-_.!~*\'()'*/`},
		{"+&=?#,;", `/*db_driver='database%2Fsql',file='%2B%26%3D%3F%23%2C%3B',func_name='%2B%26%3D%3F%23%2C%3B'*/`},
		{"日本", `/*db_driver='database%2Fsql',file='%E6%97%A5%E6%9C%AC',func_name='%E6%97%A5%E6%9C%AC'*/`},
		{"😀", `/*db_driver='database%2Fsql',file='%F0%9F%98%80',func_name='%F0%9F%98%80'*/`},
	}
	for _, c := range cases {
		// Unsorted on purpose: serializeTags must sort.
		got := serializeTags([][2]string{{"db_driver", "database/sql"}, {"func_name", c.value}, {"file", c.value}})
		if got != c.want {
			t.Errorf("value %q:\n got %s\nwant %s", c.value, got, c.want)
		}
	}
}

func TestSerializeTagsEscapesQuoteInKey(t *testing.T) {
	if got, want := serializeTags([][2]string{{"k'ey", "v"}}), `/*k\'ey='v'*/`; got != want {
		t.Errorf("got %s, want %s", got, want)
	}
	if got := serializeTags(nil); got != "" {
		t.Errorf("no tags: got %q, want empty", got)
	}
}

func TestPlacementMatchesNodeReference(t *testing.T) {
	cases := []struct {
		sql         string
		hasTrailing bool
		appended    string
	}{
		{"SELECT 1", false, "SELECT 1/*c*/"},
		{"SELECT 1;", false, "SELECT 1/*c*/;"},
		{"SELECT 1 ;  \n", false, "SELECT 1/*c*/;"},
		{"SELECT 1\n", false, "SELECT 1\n/*c*/"},
		{"SELECT 1 /*x*/", true, "SELECT 1 /*x*//*c*/"},
		{"SELECT 1 /*x*/ ;", true, "SELECT 1 /*x*//*c*/;"},
		{"SELECT '*/' FROM t", false, "SELECT '*/' FROM t/*c*/"},
		{"/*hint*/ SELECT 1", false, "/*hint*/ SELECT 1/*c*/"},
	}
	for _, c := range cases {
		if got := HasTrailingComment(c.sql); got != c.hasTrailing {
			t.Errorf("HasTrailingComment(%q) = %v, want %v", c.sql, got, c.hasTrailing)
		}
		if got := AppendComment(c.sql, "/*c*/"); got != c.appended {
			t.Errorf("AppendComment(%q) = %q, want %q", c.sql, got, c.appended)
		}
	}
}

// withRequest appends to the cached comment instead of sorting again, which
// is right only while route and method sort after every other key.
func TestWithRequestMatchesSerializeTags(t *testing.T) {
	base := [][2]string{{"db_driver", "pgx"}, {"file", "handlers/users.go:12"}, {"func_name", "handlers.ShowUser"}}
	for _, c := range []struct{ route, method string }{
		{"/users/{id}", "GET"},
		{"/users/:id", "POST"},
		{"/files/{path...}", ""},
		{"/it's/*", "DELETE"},
	} {
		// With a call site, and with db_driver alone (no application frame).
		for _, tags := range [][][2]string{base, base[:1]} {
			got := withRequest(serializeTags(tags), c.route, c.method)
			all := append([][2]string{{"route", c.route}}, tags...)
			if c.method != "" {
				all = append(all, [2]string{"method", c.method})
			}
			if w := serializeTags(all); got != w {
				t.Errorf("route %q method %q:\n got %s\nwant %s", c.route, c.method, got, w)
			}
		}
	}
	if got, want := withRequest(serializeTags(base), "", "GET"), serializeTags(base); got != want {
		t.Errorf("method without route: got %s, want %s", got, want)
	}
}
