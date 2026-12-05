package shop_test

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/acme/shop/billing"
	"github.com/acme/shop/ent"
	"github.com/acme/shop/ent/customer"
	"github.com/jmoiron/sqlx"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// Request keys through each ORM: the route and method come from the context
// the ORM passes down to database/sql. Two routes serve one call site; each
// request's id says which route it came in on, so a statement carrying the
// other route's tag is a leak. pg_stat_statements keeps one text per
// statement, so these checks read what the driver was sent.

const reqFile = "request_test.go"

// Two routes, one handler: ids from 1000 come in on the first, ids from 2000
// on the second.
const (
	routeA = "/widgets/{id}"
	routeB = "/shops/{shop}/widgets/{id}"
)

func gormWidgets(ctx context.Context, db *gorm.DB, id int64) error {
	var ws []widget
	return db.WithContext(ctx).Where("id = ?", id).Find(&ws).Error // at:gormRoute
}

func sqlxWidgets(ctx context.Context, db *sqlx.DB, id int64) error {
	var names []string
	return db.SelectContext(ctx, &names, "SELECT name FROM widgets WHERE id = $1", id) // at:sqlxRoute
}

func bunWidgets(ctx context.Context, db *bun.DB, id int64) error {
	var ws []widget
	return db.NewSelect().Model(&ws).Where("id = ?", id).Scan(ctx) // at:bunRoute
}

func entCustomers(ctx context.Context, client *ent.Client, id int64) error {
	_, err := client.Customer.Query().Where(customer.ID(int(id))).All(ctx) // at:entRoute
	return err
}

func TestRequestKeysThroughEachORM(t *testing.T) {
	ctx := context.Background()
	widgets := []string{
		"DROP TABLE IF EXISTS widgets",
		"CREATE TABLE widgets (id bigint PRIMARY KEY, name text NOT NULL)",
	}
	cases := []struct {
		name, marker, fn string
		setup            []string
		open             func(t *testing.T) (func(context.Context, int64) error, *sentRecorder)
	}{
		{"GORM", "gormRoute", "shop_test.gormWidgets", widgets, func(t *testing.T) (func(context.Context, int64) error, *sentRecorder) {
			db, rec := openRecorded(t, 0)
			gdb, err := gorm.Open(postgres.New(postgres.Config{Conn: db}), &gorm.Config{Logger: logger.Discard})
			if err != nil {
				t.Fatal(err)
			}
			return func(ctx context.Context, id int64) error { return gormWidgets(ctx, gdb, id) }, rec
		}},
		{"sqlx", "sqlxRoute", "shop_test.sqlxWidgets", widgets, func(t *testing.T) (func(context.Context, int64) error, *sentRecorder) {
			db, rec := openRecorded(t, 0)
			xdb := sqlx.NewDb(db, "pgx")
			return func(ctx context.Context, id int64) error { return sqlxWidgets(ctx, xdb, id) }, rec
		}},
		{"bun", "bunRoute", "shop_test.bunWidgets", widgets, func(t *testing.T) (func(context.Context, int64) error, *sentRecorder) {
			db, rec := openRecorded(t, 0)
			bdb := bun.NewDB(db, pgdialect.New())
			return func(ctx context.Context, id int64) error { return bunWidgets(ctx, bdb, id) }, rec
		}},
		{"ent", "entRoute", "shop_test.entCustomers", []string{"DROP TABLE IF EXISTS invoices, customers"}, func(t *testing.T) (func(context.Context, int64) error, *sentRecorder) {
			db, rec := openRecorded(t, 0)
			client := ent.NewClient(ent.Driver(entsql.OpenDB(dialect.Postgres, db)))
			if err := billing.Migrate(ctx, client); err != nil {
				t.Fatal(err)
			}
			return func(ctx context.Context, id int64) error { return entCustomers(ctx, client, id) }, rec
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			setupDB(t, c.setup...)
			lookup, rec := c.open(t)
			s := siteAt(t, reqFile, c.marker, c.fn)
			srv := serveTwoRoutes(t, lookup)
			rec.take("")

			// Two routes through one call site, one after the other.
			get(t, srv.URL+"/widgets/1000")
			get(t, srv.URL+"/shops/1/widgets/2000")
			checkRoutes(t, rec.take("db_driver="), "database/sql", s, 2, routeA, routeB)

			// The same call outside a request carries neither key.
			if err := lookup(ctx, 1000); err != nil {
				t.Fatal(err)
			}
			got := rec.take("db_driver=")
			if len(got) != 1 {
				t.Fatalf("sent %q, want one statement", got)
			}
			expectSite(t, got[0].sql, "database/sql", s, "", "")

			// Concurrent requests on both routes.
			getConcurrently(t, srv.URL, 25, "/widgets/%d", "/shops/1/widgets/%d")
			checkRoutes(t, rec.take("db_driver="), "database/sql", s, 50, routeA, routeB)
		})
	}
}

// serveTwoRoutes serves routeA and routeB from net/http's ServeMux behind
// route.Middleware, both calling lookup with the request's context and id.
func serveTwoRoutes(t *testing.T, lookup func(context.Context, int64) error) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	show := func(w http.ResponseWriter, r *http.Request) {
		id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err := lookup(r.Context(), id); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		fmt.Fprint(w, "ok")
	}
	mux.HandleFunc("GET "+routeA, show)
	mux.HandleFunc("GET "+routeB, show)
	srv := httptest.NewServer(route.Middleware(mux)(mux))
	t.Cleanup(srv.Close)
	return srv
}

func get(t *testing.T, url string) {
	t.Helper()
	res, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("GET %s: %d %s", url, res.StatusCode, body)
	}
}

// getConcurrently sends n requests on each of two routes at once: pathA with
// ids from 1000, pathB with ids from 2000.
func getConcurrently(t *testing.T, base string, n int, pathA, pathB string) {
	t.Helper()
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := range n {
		for _, path := range []string{
			fmt.Sprintf(pathA, 1000+i),
			fmt.Sprintf(pathB, 2000+i),
		} {
			wg.Go(func() {
				<-start
				res, err := http.Get(base + path)
				if err != nil {
					t.Error(err)
					return
				}
				io.Copy(io.Discard, res.Body)
				res.Body.Close()
				if res.StatusCode != http.StatusOK {
					t.Errorf("GET %s: %d", path, res.StatusCode)
				}
			})
		}
	}
	close(start)
	wg.Wait()
}

var inlinedID = regexp.MustCompile(`\b[12]\d{3}\b`)

// requestID returns the id a statement was sent for: an argument from 1000
// up, or, for an ORM that writes arguments into the text, a number there.
func requestID(t *testing.T, s sent) int64 {
	t.Helper()
	for _, a := range s.args {
		switch v := a.(type) {
		case int64:
			if v >= 1000 {
				return v
			}
		case int:
			if v >= 1000 {
				return int64(v)
			}
		}
	}
	body := s.sql[:strings.LastIndex(s.sql, "/*")]
	if m := inlinedID.FindString(body); m != "" {
		id, _ := strconv.ParseInt(m, 10, 64)
		return id
	}
	t.Fatalf("no request id in %q %v", s.sql, s.args)
	return 0
}

// checkRoutes checks that want statements were sent, each from s and
// carrying GET and the route its id came in on: routeA below 2000, routeB
// from 2000.
func checkRoutes(t *testing.T, got []sent, driver string, s site, want int, routeA, routeB string) {
	t.Helper()
	if len(got) != want {
		t.Fatalf("sent %d statements, want %d: %q", len(got), want, got)
	}
	for _, q := range got {
		r := routeA
		if requestID(t, q) >= 2000 {
			r = routeB
		}
		expectSite(t, q.sql, driver, s, r, "GET")
	}
}
