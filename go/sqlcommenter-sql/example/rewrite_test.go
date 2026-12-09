package shop_test

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/chiroute"
)

// ServeMux and chi look the route up before the middleware chain runs, so
// that the chain's statements carry it. Middleware that changes the path
// must run before that lookup, as the README says; otherwise the route
// is the one the path matched before the change.

func rewriteServeMux(db *sql.DB, documented bool) http.Handler {
	handle := func(w http.ResponseWriter, r *http.Request) { lookup(r.Context(), db) }
	mux := http.NewServeMux()
	mux.HandleFunc("GET /orders/{id}", handle)
	mux.HandleFunc("/", handle)
	if documented {
		return http.StripPrefix("/v1", route.Middleware(mux)(mux))
	}
	return route.Middleware(mux)(http.StripPrefix("/v1", mux))
}

func rewriteChi(db *sql.DB, documented bool) http.Handler {
	handle := func(w http.ResponseWriter, r *http.Request) { lookup(r.Context(), db) }
	r := chi.NewRouter()
	if documented {
		r.Use(middleware.StripSlashes, chiroute.Middleware)
	} else {
		r.Use(chiroute.Middleware, middleware.StripSlashes)
	}
	r.Get("/orders/{id}", handle)
	r.Get("/*", handle)
	return r
}

func TestPathRewritingMiddleware(t *testing.T) {
	db, rec := openRecorded(t, 0)
	st := site{at(t, "unmatched_test.go", "lookup"), "shop_test.lookup"}
	cases := []struct {
		name  string
		new   func(*sql.DB, bool) http.Handler
		url   string
		want  string
		stale string // the route stored in the order the README advises against
	}{
		{"net/http StripPrefix", rewriteServeMux, "/v1/orders/7", "/orders/{id}", "/"},
		{"chi StripSlashes", rewriteChi, "/orders/7/", "/orders/{id}", "/*"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			for _, documented := range []bool{true, false} {
				rec.take("")
				c.new(db, documented).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", c.url, nil))
				got := rec.take("request_lookup")
				if len(got) != 1 {
					t.Fatalf("documented order %v: driver received %d statements, want 1: %v", documented, len(got), got)
				}
				if documented {
					expectSite(t, got[0].sql, "database/sql", st, c.want, "GET")
					continue
				}
				// Expected to fail: the lookup runs before the path changes,
				// and nothing in the request tells it the path will.
				switch r := tags(t, got[0].sql)["route"]; r {
				case c.want:
					t.Errorf("the other order stores %s now: remove the expected failure and the README order", r)
				case c.stale:
					t.Logf("expected failure: the other order stores %s", r)
				default:
					t.Errorf("the other order stores %q, want %s, or the stale %s", r, c.want, c.stale)
				}
			}
			if !t.Failed() {
				t.Skip("expected failure: the other order stores a stale route")
			}
		})
	}
}
