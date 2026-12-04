// Package ginroute stores the path gin routes each request to, and the
// request's method, where the sqlcommenter-sql wrappers read them, so every
// statement sent with the request's context carries route and method tags.
package ginroute

import (
	"github.com/gin-gonic/gin"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
)

// Middleware returns middleware storing each request's route, c.FullPath(),
// and method in c.Request's context:
//
//	r := gin.New()
//	r.Use(ginroute.Middleware())
//
// Pass c.Request.Context() to the database. Passing c itself works only with
// the engine's ContextWithFallback set, since otherwise gin answers Value
// from its own keys alone. A request that matches no route gets neither key.
func Middleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if p := c.FullPath(); p != "" {
			c.Request = c.Request.WithContext(route.NewContext(c.Request.Context(), p, c.Request.Method))
		}
		c.Next()
	}
}
