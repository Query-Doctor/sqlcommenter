package ginroute_test

import (
	"context"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/ginroute"
)

type seen struct{ request, gin [2]string }

func newEngine(s *seen, fallback bool) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.ContextWithFallback = fallback
	r.Use(ginroute.Middleware())
	record := func(c *gin.Context) {
		s.request[0], s.request[1] = route.FromContext(c.Request.Context())
		var ctx context.Context = c
		s.gin[0], s.gin[1] = route.FromContext(ctx)
	}
	r.GET("/users/:id", record)
	r.POST("/files/*path", record)
	api := r.Group("/api")
	api.PATCH("/orders/:id", record)
	r.NoRoute(record)
	return r
}

func TestStoresTheFullPath(t *testing.T) {
	for _, fallback := range []bool{false, true} {
		s := &seen{}
		h := newEngine(s, fallback)
		for _, c := range []struct{ method, path, want string }{
			{"GET", "/users/42", "/users/:id"},
			{"POST", "/files/a/b.txt", "/files/*path"},
			{"PATCH", "/api/orders/7", "/api/orders/:id"},
			{"GET", "/nowhere", ""},
		} {
			*s = seen{}
			h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(c.method, c.path, nil))
			want := [2]string{c.want, c.method}
			if c.want == "" {
				want = [2]string{}
			}
			if s.request != want {
				t.Errorf("%s %s: c.Request.Context() has %q, want %q", c.method, c.path, s.request, want)
			}
			// gin answers Value from the request's context only with
			// ContextWithFallback.
			if wantGin := map[bool][2]string{false: {}, true: want}[fallback]; s.gin != wantGin {
				t.Errorf("fallback=%v %s %s: c has %q, want %q", fallback, c.method, c.path, s.gin, wantGin)
			}
		}
	}
}
