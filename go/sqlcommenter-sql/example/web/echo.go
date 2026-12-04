package web

import (
	"net/http"
	"strconv"

	"github.com/labstack/echo/v4"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/echoroute"
)

// NewEcho serves the order pages from Echo.
func NewEcho(s Store) http.Handler {
	e := echo.New()
	e.Use(echoroute.Middleware())
	show := func(c echo.Context) error {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		total, err := s.OrderTotal(c.Request().Context(), id)
		if err != nil {
			return err
		}
		return c.String(http.StatusOK, strconv.Itoa(total))
	}
	e.GET("/orders/:id", show)
	e.GET("/customers/:customer/orders/:id", show)
	return e
}
