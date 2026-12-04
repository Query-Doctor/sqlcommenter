package web

import (
	"fmt"
	"net/http"
	"strconv"

	"github.com/gorilla/mux"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/gorillaroute"
)

// NewGorilla serves the order pages from gorilla/mux.
func NewGorilla(s Store) http.Handler {
	r := mux.NewRouter()
	r.Use(gorillaroute.Middleware)
	show := func(w http.ResponseWriter, r *http.Request) {
		id, _ := strconv.ParseInt(mux.Vars(r)["id"], 10, 64)
		total, err := s.OrderTotal(r.Context(), id)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		fmt.Fprint(w, total)
	}
	r.HandleFunc("/orders/{id}", show).Methods("GET")
	r.HandleFunc("/customers/{customer}/orders/{id}", show).Methods("GET")
	return r
}
