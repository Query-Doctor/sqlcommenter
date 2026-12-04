package pgxcommenter_test

import (
	"context"
	"strconv"
	"testing"

	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/testapp/pgxhandlers"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/pgxcommenter"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
)

// BenchmarkQueryRow measures one statement through generated query code
// against a fake that does no I/O, so the difference between cases is the
// tagging cost. The deep cases add 40 application frames above the call, as
// a request handler behind middleware would have.
func BenchmarkQueryRow(b *testing.B) {
	for _, depth := range []int{0, 40} {
		b.Run("depth="+strconv.Itoa(depth), func(b *testing.B) { benchmarkQueryRow(b, depth) })
	}
}

// nest calls f under n extra stack frames.
func nest(n int, f func() error) error {
	if n == 0 {
		return f()
	}
	return nest(n-1, f)
}

func benchmarkQueryRow(b *testing.B, depth int) {
	cases := []struct {
		name string
		wrap func(f *fakePool) pgxhandlers.DB
		ctx  context.Context
	}{
		{"untagged", func(f *fakePool) pgxhandlers.DB { return f }, nil},
		{"tagged-cached", func(f *fakePool) pgxhandlers.DB { return pgxcommenter.Wrap(f) }, nil},
		{"tagged-cached-route", func(f *fakePool) pgxhandlers.DB { return pgxcommenter.Wrap(f) },
			route.NewContext(context.Background(), "/products/{id}", "GET")},
		{"tagged-uncached", func(f *fakePool) pgxhandlers.DB {
			db := pgxcommenter.Wrap(f)
			pgxcommenter.DisableCache(db)
			return db
		}, nil},
	}
	for _, c := range cases {
		b.Run(c.name, func(b *testing.B) {
			f := &fakePool{}
			cat := &pgxhandlers.Catalog{DB: c.wrap(f)}
			ctx := c.ctx
			if ctx == nil {
				ctx = context.Background()
			}
			show := func() error { return cat.ShowProduct(ctx, 1) }
			b.ReportAllocs()
			for i := 0; b.Loop(); i++ {
				if err := nest(depth, show); err != nil {
					b.Fatal(err)
				}
				if i%1024 == 0 {
					f.take()
				}
			}
		})
	}
}

// BenchmarkWrapPerStatement wraps a transaction for every statement, as code
// receiving a pgx.Tx from elsewhere would.
func BenchmarkWrapPerStatement(b *testing.B) {
	ctx := context.Background()
	f := &fakePool{}
	raw := &fakeTx{fakeConn{f}}
	b.ReportAllocs()
	for i := 0; b.Loop(); i++ {
		if _, err := pgxcommenter.WrapTx(raw).Exec(ctx, "UPDATE t SET a = 1"); err != nil {
			b.Fatal(err)
		}
		if i%1024 == 0 {
			f.take()
		}
	}
}
