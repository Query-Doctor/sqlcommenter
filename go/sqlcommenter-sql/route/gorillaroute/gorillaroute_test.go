package gorillaroute_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gorilla/mux"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/gorillaroute"
)

func TestStoresThePathTemplate(t *testing.T) {
	var got [2]string
	record := func(w http.ResponseWriter, r *http.Request) {
		got[0], got[1] = route.FromContext(r.Context())
	}
	r := mux.NewRouter()
	r.Use(gorillaroute.Middleware)
	r.HandleFunc("/users/{id}", record).Methods("GET")
	r.HandleFunc("/users/{id:[0-9]+}/avatar", record).Methods("POST")
	r.PathPrefix("/static/").HandlerFunc(record)
	api := r.PathPrefix("/api").Subrouter()
	api.HandleFunc("/orders/{id}", record).Methods("PATCH")
	r.NotFoundHandler = http.HandlerFunc(record)
	for _, c := range []struct{ method, path, want string }{
		{"GET", "/users/42", "/users/{id}"},
		{"POST", "/users/42/avatar", "/users/{id:[0-9]+}/avatar"},
		{"GET", "/static/app.css", "/static/"},
		{"PATCH", "/api/orders/7", "/api/orders/{id}"},
		{"GET", "/nowhere", ""},
	} {
		got = [2]string{"unset"}
		r.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(c.method, c.path, nil))
		want := [2]string{c.want, c.method}
		if c.want == "" {
			want = [2]string{}
		}
		if got != want {
			t.Errorf("%s %s: stored %q, want %q", c.method, c.path, got, want)
		}
	}
}
