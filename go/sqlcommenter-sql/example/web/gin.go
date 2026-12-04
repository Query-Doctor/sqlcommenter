package web

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/ginroute"
)

// NewGin serves the order pages from gin.
func NewGin(s Store) http.Handler {
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.Use(ginroute.Middleware())
	show := func(c *gin.Context) {
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		total, err := s.OrderTotal(c.Request.Context(), id)
		if err != nil {
			c.String(http.StatusInternalServerError, err.Error())
			return
		}
		c.String(http.StatusOK, "%d", total)
	}
	r.GET("/orders/:id", show)
	r.GET("/customers/:customer/orders/:id", show)
	return r
}
