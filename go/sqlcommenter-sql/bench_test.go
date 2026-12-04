package sqlcommenter_test

import (
	"context"
	"database/sql"
	"strconv"
	"testing"

	sqlcommenter "github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/fakedriver"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/testapp/handlers"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
)

// BenchmarkExec measures one statement through database/sql against a driver
// that does no I/O, so the difference between cases is the tagging cost. The
// deep cases add 40 application frames above the call, as a request handler
// behind middleware would have.
func BenchmarkExec(b *testing.B) {
	for _, depth := range []int{0, 40} {
		b.Run("depth="+strconv.Itoa(depth), func(b *testing.B) { benchmarkExec(b, depth) })
	}
}

// nest calls f under n extra stack frames.
func nest(n int, f func() error) error {
	if n == 0 {
		return f()
	}
	return nest(n-1, f)
}

func benchmarkExec(b *testing.B, depth int) {
	cases := []struct {
		name string
		open func(c *fakedriver.Connector) *sql.DB
		ctx  context.Context
	}{
		{"untagged", func(c *fakedriver.Connector) *sql.DB { return sql.OpenDB(c) }, nil},
		{"tagged-cached", func(c *fakedriver.Connector) *sql.DB { return sql.OpenDB(sqlcommenter.WrapConnector(c)) }, nil},
		{"tagged-cached-route", func(c *fakedriver.Connector) *sql.DB { return sql.OpenDB(sqlcommenter.WrapConnector(c)) },
			route.NewContext(context.Background(), "/users/{id}", "GET")},
		{"tagged-uncached", func(c *fakedriver.Connector) *sql.DB {
			w := sqlcommenter.WrapConnector(c)
			sqlcommenter.DisableCache(w)
			return sql.OpenDB(w)
		}, nil},
	}
	for _, c := range cases {
		b.Run(c.name, func(b *testing.B) {
			rec := &fakedriver.Recorder{}
			db := c.open(&fakedriver.Connector{Rec: rec})
			defer db.Close()
			s := &handlers.Server{DB: db}
			ctx := c.ctx
			if ctx == nil {
				ctx = context.Background()
			}
			// Through generated query code, so the walk passes its frame too.
			show := func() error { return s.ShowUser(ctx, 1) }
			b.ReportAllocs()
			for i := 0; b.Loop(); i++ {
				if err := nest(depth, show); err != nil {
					b.Fatal(err)
				}
				if i%1024 == 0 {
					rec.Take()
				}
			}
		})
	}
}
