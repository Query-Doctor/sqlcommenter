package chiroute_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/chiroute"
)

type seen struct{ chi, route, method, early string }

func newRouter(s *seen) http.Handler {
	record := func(w http.ResponseWriter, r *http.Request) {
		s.chi = chi.RouteContext(r.Context()).RoutePattern()
		s.route, s.method = route.FromContext(r.Context())
	}
	r := chi.NewRouter()
	r.Use(chiroute.Middleware)
	// Middleware registered after ours runs before chi has routed.
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			s.early, _ = route.FromContext(r.Context())
			next.ServeHTTP(w, r)
		})
	})
	r.Get("/", record)
	r.Get("/users/{id}", record)
	r.Post("/users/{id:[0-9]+}/avatar", record)
	r.Get("/files/*", record)
	r.Route("/api", func(r chi.Router) {
		r.Get("/", record)
		r.Get("/orders/{id}", record)
		r.Route("/v2", func(r chi.Router) {
			r.Put("/orders/{id}/", record)
		})
	})
	r.With(middleware.NoCache).Delete("/carts/{id}", record)
	r.Group(func(r chi.Router) {
		r.Get("/accounts/{id}", record)
	})
	admin := chi.NewRouter()
	admin.Get("/reports/{year}", record)
	r.Mount("/admin", admin)
	return r
}

func TestStoresThePatternChiReports(t *testing.T) {
	s := &seen{}
	h := newRouter(s)
	for _, c := range []struct{ method, path, want string }{
		{"GET", "/", "/"},
		{"GET", "/users/42", "/users/{id}"},
		{"POST", "/users/42/avatar", "/users/{id:[0-9]+}/avatar"},
		{"GET", "/files/a/b.txt", "/files/*"},
		{"GET", "/api", "/api"},
		{"GET", "/api/", "/api"},
		{"GET", "/api/orders/7", "/api/orders/{id}"},
		{"PUT", "/api/v2/orders/7/", "/api/v2/orders/{id}"},
		{"DELETE", "/carts/3", "/carts/{id}"},
		{"GET", "/accounts/3", "/accounts/{id}"},
		{"GET", "/admin/reports/2026", "/admin/reports/{year}"},
	} {
		*s = seen{}
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(c.method, c.path, nil))
		if s.chi != c.want {
			t.Fatalf("%s %s: chi reports %q, test expects %q", c.method, c.path, s.chi, c.want)
		}
		if s.route != c.want || s.method != c.method || s.early != c.want {
			t.Errorf("%s %s: stored %q %q (before routing %q), want %q %q", c.method, c.path, s.route, s.method, s.early, c.want, c.method)
		}
	}
}

func TestNoRouteNoKeys(t *testing.T) {
	s := &seen{}
	h := newRouter(s)
	for _, c := range []struct{ method, path string }{{"GET", "/nowhere"}, {"POST", "/users/42"}, {"BREW", "/users/42"}} {
		*s = seen{early: "unset"}
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(c.method, c.path, nil))
		if s.early != "" {
			t.Errorf("%s %s: stored route %q, want none", c.method, c.path, s.early)
		}
	}
}

// Registered inside a subrouter, the middleware still stores the full
// pattern, not the part below the subrouter's prefix.
func TestInsideASubrouter(t *testing.T) {
	s := &seen{}
	record := func(w http.ResponseWriter, r *http.Request) {
		s.route, s.method = route.FromContext(r.Context())
	}
	r := chi.NewRouter()
	r.Route("/api", func(r chi.Router) {
		r.Use(chiroute.Middleware)
		r.Get("/orders/{id}", record)
	})
	r.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/orders/7", nil))
	if s.route != "/api/orders/{id}" || s.method != "GET" {
		t.Errorf("stored %q %q, want /api/orders/{id} GET", s.route, s.method)
	}
}
