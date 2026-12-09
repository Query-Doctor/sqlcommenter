// Package route carries the route pattern and HTTP method of the request a
// statement serves, which the database/sql and pgx wrappers in this module
// add to the statement's comment as the route and method tags.
//
// Middleware fills them in for net/http's ServeMux. The chiroute, ginroute,
// echoroute and gorillaroute modules below this directory do it for those
// routers. Any other router can call NewContext with its own pattern.
package route

import (
	"context"
	"net/http"
	"path"
	"strings"
)

type key struct{}

type request struct {
	pattern, method string
}

// NewContext returns a copy of ctx carrying a request's route pattern, such
// as "/users/{id}", and its HTTP method. Pass the pattern, never the request
// path: "/users/42" would make a route per user, and a statement text per
// user. With an empty pattern it returns ctx unchanged.
func NewContext(ctx context.Context, pattern, method string) context.Context {
	if pattern == "" {
		return ctx
	}
	return context.WithValue(ctx, key{}, request{pattern: pattern, method: method})
}

// FromContext returns the route pattern and method stored by NewContext, or
// empty strings when ctx carries none.
func FromContext(ctx context.Context) (pattern, method string) {
	if ctx == nil {
		return "", ""
	}
	r, _ := ctx.Value(key{}).(request)
	return r.pattern, r.method
}

// Middleware returns middleware that stores, for each request, the path of
// the pattern mux matches and the request's method. Wrap mux itself, or a
// chain of middleware ending in mux, so that statements sent by that
// middleware carry the route too:
//
//	http.ListenAndServe(addr, route.Middleware(mux)(auth(mux)))
//
// The pattern is looked up before the request reaches mux, because mux sets
// Request.Pattern only on the request it is handed, which middleware in
// between may have replaced. Middleware that changes the path, such as
// http.StripPrefix, goes outside, not in between. A request mux matches no
// pattern for gets neither key.
func Middleware(mux *http.ServeMux) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if pattern := muxPattern(mux, r); pattern != "" {
				r = r.WithContext(NewContext(r.Context(), patternPath(pattern), r.Method))
			}
			next.ServeHTTP(w, r)
		})
	}
}

// muxPattern returns the pattern mux matches for r. For a request it
// redirects to add a trailing slash, Go 1.24's ServeMux.Handler returns the
// path redirected to, the cleaned request path and a slash, instead of the
// pattern (Go 1.25 returns the pattern). That path would make a route per
// request and carry its parameters, so the pattern is looked up for it.
func muxPattern(mux *http.ServeMux, r *http.Request) string {
	_, pattern := mux.Handler(r)
	if pattern == "" || pattern != cleanPath(r.URL.Path)+"/" {
		return pattern
	}
	u := *r.URL
	u.Path, u.RawPath = pattern, ""
	redirected := *r
	redirected.URL = &u
	_, pattern = mux.Handler(&redirected)
	return pattern
}

// cleanPath is net/http's: path.Clean, rooted, keeping a trailing slash.
func cleanPath(p string) string {
	if p == "" {
		return "/"
	}
	if p[0] != '/' {
		p = "/" + p
	}
	np := path.Clean(p)
	if p[len(p)-1] == '/' && np != "/" {
		np += "/"
	}
	return np
}

// patternPath drops the method and host from a ServeMux pattern,
// "[METHOD ][HOST]/[PATH]", since method is a tag of its own and route
// names a path.
func patternPath(pattern string) string {
	if i := strings.IndexAny(pattern, " \t"); i >= 0 {
		pattern = strings.TrimLeft(pattern[i:], " \t")
	}
	if i := strings.IndexByte(pattern, '/'); i > 0 {
		pattern = pattern[i:]
	}
	return pattern
}
