package sqlcommenter_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
)

// TestServeMuxRequestKeysInTheSQL serves requests from a ServeMux wrapped in
// route.Middleware, with a session middleware in between that queries on
// every request, and reads the statements the driver received. Neither the
// request's path nor its query string may reach them: only a pattern the
// mux matched, or no route at all.
func TestServeMuxRequestKeysInTheSQL(t *testing.T) {
	db, rec := openFake(t, false)
	query := func(r *http.Request) {
		db.QueryRowContext(r.Context(), "SELECT 1").Scan(new(int))
	}
	mux := http.NewServeMux()
	handle := func(w http.ResponseWriter, r *http.Request) { query(r) }
	mux.HandleFunc("GET /orders/{id}", handle)
	mux.HandleFunc("/reset-password/{token}/", handle)
	mux.HandleFunc("GET api.acme.test/carts/{id}/", handle)
	session := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			query(r)
			next.ServeHTTP(w, r)
		})
	}
	h := route.Middleware(mux)(session(mux))

	for _, c := range []struct {
		method, url string
		route       string // "" for no route and no method
		statements  int    // the session's, and the handler's if one runs
	}{
		{"GET", "/orders/7", "/orders/{id}", 2},
		{"GET", "/reset-password/abc123/?token=s3cret", "/reset-password/{token}/", 2},
		{"GET", "/reset-password/abc123?token=s3cret", "/reset-password/{token}/", 1},
		// A path that is cleaned and then redirected to add a slash. Go
		// 1.24's ServeMux.Handler names the cleaned path, not the pattern.
		{"GET", "/x/../reset-password/abc123?token=s3cret", "/reset-password/{token}/", 1},
		{"GET", "/reset-password//abc123?token=s3cret", "/reset-password/{token}/", 1},
		{"GET", "/reset-password/abc123/../abc123?token=s3cret", "/reset-password/{token}/", 1},
		{"GET", "http://api.acme.test/x/../carts/abc123?token=s3cret", "/carts/{id}/", 1},
		{"GET", "/nowhere/abc123?token=s3cret", "", 1},
		{"POST", "/orders/abc123?token=s3cret", "", 1}, // 405
	} {
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(c.method, c.url, nil))
		got := rec.Take()
		if len(got) != c.statements {
			t.Fatalf("%s %s: driver received %q, want %d statements", c.method, c.url, got, c.statements)
		}
		for _, q := range got {
			if strings.Contains(q, "abc123") || strings.Contains(q, "s3cret") {
				t.Errorf("%s %s: the request's URL reached the SQL: %q", c.method, c.url, q)
			}
			tg := tags(t, q)
			want := [2]string{c.route, c.method}
			if c.route == "" {
				want = [2]string{}
			}
			if g := [2]string{tg["route"], tg["method"]}; g != want {
				t.Errorf("%s %s: %q has route and method %q, want %q", c.method, c.url, q, g, want)
			}
		}
	}
}
