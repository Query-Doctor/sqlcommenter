// Package echoroute stores the path Echo v4 routes each request to, and the
// request's method, where the sqlcommenter-sql wrappers read them, so every
// statement sent with the request's context carries route and method tags.
package echoroute

import (
	"github.com/labstack/echo/v4"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
)

// Middleware returns middleware storing each request's route, c.Path(), and
// method in the context of c.Request(). Register it with Use, which runs
// after routing; Pre runs before it, when the route is not known yet:
//
//	e := echo.New()
//	e.Use(echoroute.Middleware())
//
// Pass c.Request().Context() to the database. A request that matches no
// route gets neither key, except where Echo matches it to a catch-all, which
// is stored: below a group with middleware, the group's ("/api/*"), and a
// RouteNotFound route.
//
// For a path whose routes all serve other methods, Echo sets c.Path() to
// one of them and answers 405 (or 204 to OPTIONS) from its own handler. The
// Allow header value it stores on the context then marks the request as
// matching no route.
func Middleware() echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			if p := c.Path(); p != "" && c.Get(echo.ContextKeyHeaderAllow) == nil {
				r := c.Request()
				c.SetRequest(r.WithContext(route.NewContext(r.Context(), p, r.Method)))
			}
			return next(c)
		}
	}
}
