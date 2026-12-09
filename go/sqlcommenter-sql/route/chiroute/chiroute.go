// Package chiroute stores the pattern chi routes each request to, and the
// request's method, where the sqlcommenter-sql wrappers read them, so every
// statement sent with the request's context carries route and method tags.
package chiroute

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
)

// Middleware stores the route pattern and method of each request. Register
// it on the root router, so statements sent by later middleware carry the
// route too:
//
//	r := chi.NewRouter()
//	r.Use(chiroute.Middleware)
//
// The pattern is found up front with the router's own lookup, because chi
// completes RoutePattern only while routing, after middleware on the root
// router has started, and recycles the route context once the request ends.
// Register middleware that changes the routing path, such as
// middleware.StripSlashes, before this one. A request that matches no route
// gets neither key.
func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if rctx := chi.RouteContext(r.Context()); rctx != nil && rctx.Routes != nil {
			method := rctx.RouteMethod
			if method == "" {
				method = r.Method
			}
			if p := rctx.Routes.Find(chi.NewRouteContext(), method, routePath(r, rctx)); p != "" {
				r = r.WithContext(route.NewContext(r.Context(), clean(p), r.Method))
			}
		}
		next.ServeHTTP(w, r)
	})
}

// routePath returns the path the root router routes on. Before routing,
// chi reads RoutePath when middleware has rewritten it, else the URL. Once a
// subrouter has taken over, RoutePath is relative to it, so the full URL
// path is used with the root router instead.
func routePath(r *http.Request, rctx *chi.Context) string {
	if rctx.RoutePath != "" && len(rctx.RoutePatterns) == 0 {
		return rctx.RoutePath
	}
	if r.URL.RawPath != "" {
		return r.URL.RawPath
	}
	if r.URL.Path != "" {
		return r.URL.Path
	}
	return "/"
}

// clean gives the pattern Find returns the form chi's RoutePattern gives the
// same route: Find joins a mounted router's prefix to the root route of the
// subrouter as "/api/", where RoutePattern says "/api".
func clean(p string) string {
	for strings.Contains(p, "/*/") {
		p = strings.ReplaceAll(p, "/*/", "/")
	}
	if p != "/" {
		p = strings.TrimSuffix(p, "//")
		p = strings.TrimSuffix(p, "/")
	}
	return p
}
