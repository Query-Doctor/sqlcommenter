package echoroute_test

import (
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v4"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/echoroute"
)

func TestStoresThePath(t *testing.T) {
	var got, early [2]string
	e := echo.New()
	e.Use(echoroute.Middleware())
	// Middleware registered after ours sees the route too.
	e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			early[0], early[1] = route.FromContext(c.Request().Context())
			return next(c)
		}
	})
	record := func(c echo.Context) error {
		got[0], got[1] = route.FromContext(c.Request().Context())
		return nil
	}
	e.GET("/users/:id", record)
	e.POST("/files/*", record)
	e.Group("/api").PATCH("/orders/:id", record)
	for _, c := range []struct{ method, path, want string }{
		{"GET", "/users/42", "/users/:id"},
		{"POST", "/files/a/b.txt", "/files/*"},
		{"PATCH", "/api/orders/7", "/api/orders/:id"},
		{"GET", "/nowhere", ""},
	} {
		got, early = [2]string{}, [2]string{}
		e.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(c.method, c.path, nil))
		want := [2]string{c.want, c.method}
		if c.want == "" {
			want = [2]string{}
		}
		if early != want || c.want != "" && got != want {
			t.Errorf("%s %s: handler saw %q, middleware %q, want %q", c.method, c.path, got, early, want)
		}
	}
}

// Pre middleware runs before Echo routes the request, when c.Path() is empty.
func TestPreSeesNoRoute(t *testing.T) {
	got := [2]string{"unset"}
	e := echo.New()
	e.Pre(echoroute.Middleware())
	e.GET("/users/:id", func(c echo.Context) error {
		got[0], got[1] = route.FromContext(c.Request().Context())
		return nil
	})
	e.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/users/42", nil))
	if got != [2]string{} {
		t.Errorf("stored %q, want nothing", got)
	}
}

// A request whose path matches a route registered for other methods matches
// no route: Echo answers 405, or 204 to OPTIONS, from a handler of its own.
func TestNoRouteForAnotherMethod(t *testing.T) {
	var got [2]string
	e := echo.New()
	e.Use(echoroute.Middleware())
	e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			got[0], got[1] = route.FromContext(c.Request().Context())
			return next(c)
		}
	})
	e.GET("/users/:id", func(c echo.Context) error { return nil })
	for _, method := range []string{"POST", "OPTIONS"} {
		got = [2]string{"unset"}
		e.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(method, "/users/42", nil))
		if got != [2]string{} {
			t.Errorf("%s /users/42: stored %q, want nothing", method, got)
		}
	}
}
