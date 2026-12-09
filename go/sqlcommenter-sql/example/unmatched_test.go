package shop_test

import (
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/go-chi/chi/v5"
	"github.com/gorilla/mux"
	"github.com/labstack/echo/v4"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/chiroute"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/echoroute"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/ginroute"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/gorillaroute"
)

// lookup is the one statement every app below sends: from a session
// middleware on every request, from each route's handler, and from the
// not-found handler.
func lookup(ctx context.Context, db *sql.DB) {
	db.QueryRowContext(ctx, "SELECT 1 AS request_lookup").Scan(new(int)) // at:lookup
}

// Each app serves GET /orders/{id} at the root, and GET /items/{id} from a
// subrouter under /api and from one under /tenants/{tenant}, the way each
// router nests one, with the session middleware registered after ours as
// the README says. ServeMux nests a mux under /api only: http.StripPrefix
// strips no parameter.

func unmatchedServeMux(db *sql.DB) http.Handler {
	handle := func(w http.ResponseWriter, r *http.Request) { lookup(r.Context(), db) }
	mux := http.NewServeMux()
	mux.HandleFunc("GET /orders/{id}", handle)
	api := http.NewServeMux()
	api.HandleFunc("GET /items/{id}", handle)
	mux.Handle("/api/", http.StripPrefix("/api", api))
	mux.HandleFunc("GET /tenants/{tenant}/items/{id}", handle)
	session := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			lookup(r.Context(), db)
			next.ServeHTTP(w, r)
		})
	}
	return route.Middleware(mux)(session(mux))
}

func unmatchedChi(db *sql.DB) http.Handler {
	handle := func(w http.ResponseWriter, r *http.Request) { lookup(r.Context(), db) }
	r := chi.NewRouter()
	r.Use(chiroute.Middleware)
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			lookup(r.Context(), db)
			next.ServeHTTP(w, r)
		})
	})
	r.Get("/orders/{id}", handle)
	api := chi.NewRouter()
	api.Get("/items/{id}", handle)
	r.Mount("/api", api)
	r.Route("/tenants/{tenant}", func(r chi.Router) {
		r.Get("/items/{id}", handle)
	})
	r.NotFound(handle)
	r.MethodNotAllowed(handle)
	return r
}

func unmatchedGin(db *sql.DB) http.Handler {
	handle := func(c *gin.Context) { lookup(c.Request.Context(), db) }
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.Use(ginroute.Middleware())
	r.Use(func(c *gin.Context) { lookup(c.Request.Context(), db) })
	r.GET("/orders/:id", handle)
	r.Group("/api").GET("/items/:id", handle)
	r.Group("/tenants/:tenant").GET("/items/:id", handle)
	r.NoRoute(handle)
	return r
}

func unmatchedEcho(db *sql.DB) http.Handler {
	handle := func(c echo.Context) error { lookup(c.Request().Context(), db); return nil }
	e := echo.New()
	e.Use(echoroute.Middleware())
	e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			lookup(c.Request().Context(), db)
			return next(c)
		}
	})
	e.GET("/orders/:id", handle)
	e.Group("/api").GET("/items/:id", handle)
	e.Group("/tenants/:tenant").GET("/items/:id", handle)
	return e
}

// gorilla/mux runs Use middleware only for a matched route, so here the
// not-found handler is the one statement an unmatched request sends.
func unmatchedGorilla(db *sql.DB) http.Handler {
	handle := func(w http.ResponseWriter, r *http.Request) { lookup(r.Context(), db) }
	r := mux.NewRouter()
	r.Use(gorillaroute.Middleware)
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			lookup(r.Context(), db)
			next.ServeHTTP(w, r)
		})
	})
	r.HandleFunc("/orders/{id}", handle).Methods("GET")
	r.PathPrefix("/api").Subrouter().HandleFunc("/items/{id}", handle).Methods("GET")
	r.PathPrefix("/tenants/{tenant}").Subrouter().HandleFunc("/items/{id}", handle).Methods("GET")
	r.NotFoundHandler = http.HandlerFunc(handle)
	r.MethodNotAllowedHandler = http.HandlerFunc(handle)
	return r
}

// TestUnmatchedRequestsSendNoRoute serves matched and unmatched requests
// from each router and reads every statement the driver received. A matched
// request's carry the full pattern, mount prefix included, and no value of
// the prefix's parameter, from the session
// middleware as from the handler. An unmatched request's (404, 405) carry no
// route and no method, and nothing of its URL.
func TestUnmatchedRequestsSendNoRoute(t *testing.T) {
	db, rec := openRecorded(t, 0)
	st := site{at(t, "unmatched_test.go", "lookup"), "shop_test.lookup"}
	routers := []struct {
		name                       string
		new                        func(*sql.DB) http.Handler
		order, item, below, tenant string
		sent                       [7]int // statements per case below
	}{
		// A nested ServeMux is a handler to the outer one, which knows no
		// pattern below "/api/", for a request the inner one matches or not.
		{"net/http", unmatchedServeMux, "/orders/{id}", "/api/", "/api/", "/tenants/{tenant}/items/{id}", [7]int{2, 2, 1, 1, 1, 2, 1}},
		{"chi", unmatchedChi, "/orders/{id}", "/api/items/{id}", "", "/tenants/{tenant}/items/{id}", [7]int{2, 2, 2, 2, 2, 2, 2}},
		{"gin", unmatchedGin, "/orders/:id", "/api/items/:id", "", "/tenants/:tenant/items/:id", [7]int{2, 2, 2, 2, 2, 2, 2}},
		{"echo", unmatchedEcho, "/orders/:id", "/api/items/:id", "", "/tenants/:tenant/items/:id", [7]int{2, 2, 1, 1, 1, 2, 1}},
		{"gorilla/mux", unmatchedGorilla, "/orders/{id}", "/api/items/{id}", "", "/tenants/{tenant}/items/{id}", [7]int{2, 2, 1, 1, 1, 2, 1}},
	}
	for _, r := range routers {
		t.Run(r.name, func(t *testing.T) {
			h := r.new(db)
			for i, c := range []struct{ method, url, route string }{
				{"GET", "/orders/7", r.order},
				{"GET", "/api/items/7", r.item},
				{"GET", "/reset-password/abc123?token=s3cret", ""},
				{"POST", "/orders/abc123?token=s3cret", ""},
				{"GET", "/api/reset-password/abc123?token=s3cret", r.below},
				{"GET", "/tenants/acme42/items/7", r.tenant},
				{"GET", "/tenants/acme42/reset-password/abc123?token=s3cret", ""},
			} {
				rec.take("")
				h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(c.method, c.url, nil))
				got := rec.take("request_lookup")
				if len(got) != r.sent[i] {
					t.Fatalf("%s %s: driver received %d statements, want %d: %v", c.method, c.url, len(got), r.sent[i], got)
				}
				for _, s := range got {
					if strings.Contains(s.sql, "abc123") || strings.Contains(s.sql, "s3cret") || strings.Contains(s.sql, "acme42") {
						t.Errorf("%s %s: the URL reached the SQL: %q", c.method, c.url, s.sql)
					}
					expectSite(t, s.sql, "database/sql", st, c.route, c.method)
				}
			}
		})
	}
}
