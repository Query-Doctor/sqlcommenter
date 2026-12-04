package pgxcommenter

import (
	"runtime"
	"testing"
)

// pgx frames and generated query code are never the caller; the application
// and its own batch.go are.
func TestSkippedFrames(t *testing.T) {
	r := newResolver([]Option{WithSkipPackages("github.com/acme/repo")})
	for _, c := range []struct {
		fn, file string
		skip     bool
	}{
		{selfPackage + ".(*DB).Query", "/x/pgxcommenter.go", true},
		{"github.com/jackc/pgx/v5.BeginFunc", "/go/pkg/mod/github.com/jackc/pgx/v5@v5.13.0/tx.go", true},
		{"github.com/jackc/pgx/v5/pgxpool.(*Pool).Query", "/go/pkg/mod/github.com/jackc/pgx/v5@v5.13.0/pgxpool/pool.go", true},
		{"github.com/jackc/puddle/v2.(*Pool[...]).Acquire", "/go/pkg/mod/github.com/jackc/puddle/v2@v2.2.2/pool.go", true},
		{"github.com/acme/shop/db.(*Queries).GetUser", "/x/db/query.sql.go", true},
		{"github.com/acme/shop/db.(*Queries).CreateUsers", "/x/db/batch.go", true},
		{"github.com/acme/repo/users.Find", "/x/users.go", true},
		{"github.com/acme/shop/jobs.Run", "/x/jobs/batch.go", false},
		{"github.com/acme/shop/handlers.Get", "/x/handlers/users.go", false},
		{"github.com/jackcx/lib.F", "/x/lib.go", false},
	} {
		if got := r.SkipFrame(runtime.Frame{Function: c.fn, File: c.file}); got != c.skip {
			t.Errorf("SkipFrame(%s, %s) = %v, want %v", c.fn, c.file, got, c.skip)
		}
	}
}
