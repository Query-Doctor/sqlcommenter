package route_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
)

type userKey struct{}

func TestMiddlewareStoresTheServeMuxPattern(t *testing.T) {
	var inHandler, inAuth [2]string
	record := func(w http.ResponseWriter, r *http.Request) {
		inHandler[0], inHandler[1] = route.FromContext(r.Context())
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /users/{id}", record)
	mux.HandleFunc("/orders/{id}/items/", record)
	mux.HandleFunc("POST api.acme.test/carts/{id}", record)
	// Middleware between ours and the mux replaces the request, as most do.
	auth := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			inAuth[0], inAuth[1] = route.FromContext(r.Context())
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userKey{}, "ada")))
		})
	}
	h := route.Middleware(mux)(auth(mux))

	for _, c := range []struct {
		method, url           string
		wantRoute, wantMethod string
	}{
		{"GET", "/users/42", "/users/{id}", "GET"},
		{"HEAD", "/users/42", "/users/{id}", "HEAD"},
		{"PATCH", "/orders/7/items/3", "/orders/{id}/items/", "PATCH"},
		{"POST", "http://api.acme.test/carts/9", "/carts/{id}", "POST"},
		// Redirects, which reach no handler: the pattern of the route
		// redirected to.
		{"GET", "/orders/7/items", "/orders/{id}/items/", "GET"},
		{"GET", "/users/../users/42", "/users/{id}", "GET"},
		{"GET", "/nowhere", "", ""},
		{"POST", "/users/42", "", ""}, // 405: no pattern matched
	} {
		inHandler, inAuth = [2]string{"unset"}, [2]string{}
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(c.method, c.url, nil))
		want := [2]string{c.wantRoute, c.wantMethod}
		if inAuth != want {
			t.Errorf("%s %s: middleware before the mux saw %q, want %q", c.method, c.url, inAuth, want)
		}
		if inHandler != [2]string{"unset"} && inHandler != want {
			t.Errorf("%s %s: handler saw %q, want %q", c.method, c.url, inHandler, want)
		}
	}
}

func TestNewContext(t *testing.T) {
	ctx := context.Background()
	if p, m := route.FromContext(ctx); p != "" || m != "" {
		t.Errorf("empty context: got %q %q", p, m)
	}
	if got := route.NewContext(ctx, "", "GET"); got != ctx {
		t.Error("an empty pattern must leave the context unchanged")
	}
	if p, m := route.FromContext(route.NewContext(ctx, "/users/:id", "GET")); p != "/users/:id" || m != "GET" {
		t.Errorf("got %q %q", p, m)
	}
}

// ServeMux has no mounts: a mux behind http.StripPrefix is a handler to the
// outer one, whose pattern is all the outer middleware finds. Wrapping the
// inner mux too replaces it with the inner pattern, without the prefix.
func TestNestedServeMux(t *testing.T) {
	var got [2]string
	inner := http.NewServeMux()
	inner.HandleFunc("GET /items/{id}", func(w http.ResponseWriter, r *http.Request) {
		got[0], got[1] = route.FromContext(r.Context())
	})
	for _, c := range []struct {
		name      string
		wrapInner bool
		want      string
	}{
		{"outer only", false, "/api/"},
		{"inner too", true, "/items/{id}"},
	} {
		var h http.Handler = inner
		if c.wrapInner {
			h = route.Middleware(inner)(inner)
		}
		outer := http.NewServeMux()
		outer.Handle("/api/", http.StripPrefix("/api", h))
		got = [2]string{}
		route.Middleware(outer)(outer).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/items/7", nil))
		if got != [2]string{c.want, "GET"} {
			t.Errorf("%s: stored %q, want %q GET", c.name, got, c.want)
		}
	}
}
