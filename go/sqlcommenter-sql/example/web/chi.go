package web

import (
	"fmt"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/chiroute"
)

// NewChi serves the order pages from chi, the second one from a subrouter.
func NewChi(s Store) http.Handler {
	r := chi.NewRouter()
	r.Use(chiroute.Middleware)
	show := func(w http.ResponseWriter, r *http.Request) {
		id, _ := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
		total, err := s.OrderTotal(r.Context(), id)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		fmt.Fprint(w, total)
	}
	r.Get("/orders/{id}", show)
	r.Route("/customers/{customer}", func(r chi.Router) {
		r.Get("/orders/{id}", show)
	})
	return r
}
