package web

import (
	"fmt"
	"net/http"
	"strconv"

	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
)

// NewServeMux serves the order pages from net/http's ServeMux.
func NewServeMux(s Store) http.Handler {
	mux := http.NewServeMux()
	show := func(w http.ResponseWriter, r *http.Request) {
		id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
		total, err := s.OrderTotal(r.Context(), id)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		fmt.Fprint(w, total)
	}
	mux.HandleFunc("GET /orders/{id}", show)
	mux.HandleFunc("GET /customers/{customer}/orders/{id}", show)
	return route.Middleware(mux)(mux)
}
