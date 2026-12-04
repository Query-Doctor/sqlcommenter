// Package gorillaroute stores the path template gorilla/mux matches for each
// request, and the request's method, where the sqlcommenter-sql wrappers
// read them, so every statement sent with the request's context carries
// route and method tags.
package gorillaroute

import (
	"net/http"

	"github.com/gorilla/mux"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
)

// Middleware stores the route's path template, such as "/users/{id}", and
// the request's method. Register it on the router with Use, which runs it
// once a route has matched:
//
//	r := mux.NewRouter()
//	r.Use(gorillaroute.Middleware)
//
// A route without a path template, or a request outside a router, gets
// neither key.
func Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if rt := mux.CurrentRoute(r); rt != nil {
			if p, err := rt.GetPathTemplate(); err == nil {
				r = r.WithContext(route.NewContext(r.Context(), p, r.Method))
			}
		}
		next.ServeHTTP(w, r)
	})
}
