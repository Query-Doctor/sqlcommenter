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

// Expected to fail: a request no route of the app matches should get no
// route. Group.Use registers RouteNotFound routes for the group's prefix so
// that its middleware runs on such a request, and Echo matches the request
// to "/api/*" as to any route; so it does to a RouteNotFound route the app
// registers. Telling them apart would take a scan of the route table on
// every request. The URL stays out either way.
func TestCatchAllIsNoRoute(t *testing.T) {
	for _, c := range []struct {
		name, url, catchAll string
		register            func(e *echo.Echo, record echo.MiddlewareFunc)
	}{
		{"group with middleware", "/api/reset-password/abc123?token=s3cret", "/api/*", func(e *echo.Echo, record echo.MiddlewareFunc) {
			e.Group("/api", record).GET("/items/:id", func(c echo.Context) error { return nil })
		}},
		{"RouteNotFound", "/reset-password/abc123?token=s3cret", "/*", func(e *echo.Echo, record echo.MiddlewareFunc) {
			e.Use(record)
			e.RouteNotFound("/*", func(c echo.Context) error { return nil })
		}},
	} {
		got := [2]string{"unset"}
		e := echo.New()
		e.Use(echoroute.Middleware())
		c.register(e, func(next echo.HandlerFunc) echo.HandlerFunc {
			return func(c echo.Context) error {
				got[0], got[1] = route.FromContext(c.Request().Context())
				return next(c)
			}
		})
		e.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", c.url, nil))
		switch got {
		case [2]string{}:
			t.Errorf("%s: passes now: remove the expected failure, and the README limit", c.name)
		case [2]string{c.catchAll, "GET"}:
			t.Logf("%s: expected failure: stores Echo's catch-all, %s", c.name, c.catchAll)
		default:
			t.Errorf("%s: stored %q, want nothing, or Echo's catch-all %s", c.name, got, c.catchAll)
		}
	}
	if !t.Failed() {
		t.Skip("expected failure: Echo's catch-all routes are stored")
	}
}
