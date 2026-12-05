package shop_test

import (
	"context"
	"database/sql"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/acme/shop/web"
	"github.com/jackc/pgx/v5/pgxpool"
	sqlcommenter "github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/pgxcommenter"
)

// TestRoutesReachPgStatStatements serves two pages from each router, both
// reading through one call site, and checks what pg_stat_statements records
// for each page, and for the same call outside a request. Set PILOT_PG_DSN
// to a database you own: the test resets that database's pg_stat_statements
// entries.
//
// pg_stat_statements ignores comments when it groups statements and keeps
// the first text it saw, so the two pages' statements, which differ only in
// their comment, are one entry. The entries are reset before each request to
// see each page's text.
func TestRoutesReachPgStatStatements(t *testing.T) {
	dsn := pgDSN(t)
	ctx := context.Background()
	admin, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	exec := func(q string) {
		t.Helper()
		if _, err := admin.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	exec("CREATE EXTENSION IF NOT EXISTS pg_stat_statements")
	exec("DROP TABLE IF EXISTS route_orders")
	exec("CREATE TABLE route_orders (id bigint PRIMARY KEY, total int NOT NULL)")
	exec("INSERT INTO route_orders VALUES (7, 3)")
	reset := func() {
		exec("SELECT pg_stat_statements_reset(0, (SELECT oid FROM pg_database WHERE datname = current_database()), 0)")
	}
	stored := func() map[string]string {
		t.Helper()
		var q string
		err := admin.QueryRowContext(ctx, `SELECT query FROM pg_stat_statements s
			JOIN pg_database d ON d.oid = s.dbid
			WHERE d.datname = current_database() AND query LIKE '%route_orders%func_name%'`).Scan(&q)
		if err != nil {
			t.Fatalf("reading the recorded statement: %v", err)
		}
		t.Logf("stored: %s", q)
		return tags(t, q)
	}

	db, err := sqlcommenter.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	stores := []struct {
		name, driver, fn, marker string
		store                    web.Store
	}{
		{"database/sql", "database/sql", "web.SQLStore.OrderTotal", "SQLStore", web.SQLStore{DB: db}},
		{"pgx", "pgx", "web.PgxStore.OrderTotal", "PgxStore", web.PgxStore{DB: pgxcommenter.Wrap(pool)}},
	}
	routers := []struct {
		name          string
		new           func(web.Store) http.Handler
		order, nested string
	}{
		{"net/http", web.NewServeMux, "/orders/{id}", "/customers/{customer}/orders/{id}"},
		{"chi", web.NewChi, "/orders/{id}", "/customers/{customer}/orders/{id}"},
		{"gin", web.NewGin, "/orders/:id", "/customers/:customer/orders/:id"},
		{"echo", web.NewEcho, "/orders/:id", "/customers/:customer/orders/:id"},
		{"gorilla/mux", web.NewGorilla, "/orders/{id}", "/customers/{customer}/orders/{id}"},
	}
	for _, s := range stores {
		file := at(t, "web/store.go", s.marker)
		check := func(t *testing.T, got map[string]string, route, method string) {
			t.Helper()
			want := map[string]string{"db_driver": s.driver, "file": file, "func_name": s.fn}
			if route != "" {
				want["route"], want["method"] = route, method
			}
			if len(got) != len(want) {
				t.Errorf("tags %v, want %v", got, want)
			}
			for k, v := range want {
				if got[k] != v {
					t.Errorf("%s = %q, want %q (all tags %v)", k, got[k], v, got)
				}
			}
		}
		for _, r := range routers {
			t.Run(s.name+"/"+r.name, func(t *testing.T) {
				srv := httptest.NewServer(r.new(s.store))
				defer srv.Close()
				for _, page := range []struct{ path, route string }{
					{"/orders/7", r.order},
					{"/customers/1/orders/7", r.nested},
				} {
					reset()
					res, err := http.Get(srv.URL + page.path)
					if err != nil {
						t.Fatal(err)
					}
					body, _ := io.ReadAll(res.Body)
					res.Body.Close()
					if res.StatusCode != http.StatusOK || string(body) != "3" {
						t.Fatalf("GET %s: %d %q", page.path, res.StatusCode, body)
					}
					check(t, stored(), page.route, "GET")
				}
			})
		}
		t.Run(s.name+"/outside a request", func(t *testing.T) {
			reset()
			if _, err := s.store.OrderTotal(ctx, 7); err != nil {
				t.Fatal(err)
			}
			check(t, stored(), "", "")
		})
	}
}

// TestConcurrentRequestsKeepTheirRoutes sends requests on both pages of each
// router at once, through each store, and checks every statement the driver
// was sent carries the route of the request that sent it. A page's id says
// which route it came in on: ids from 1000 on the first, from 2000 on the
// nested one.
func TestConcurrentRequestsKeepTheirRoutes(t *testing.T) {
	setupDB(t,
		"DROP TABLE IF EXISTS route_orders",
		"CREATE TABLE route_orders (id bigint PRIMARY KEY, total int NOT NULL)",
		"INSERT INTO route_orders SELECT g, 3 FROM generate_series(1000, 2999) g",
	)
	sqlDB, sqlRec := openRecorded(t, 0)
	pgxDB, _, pgxRec := openPgx(t, 0)
	stores := []struct {
		name, driver, fn, marker string
		store                    web.Store
		rec                      *sentRecorder
	}{
		{"database/sql", "database/sql", "web.SQLStore.OrderTotal", "SQLStore", web.SQLStore{DB: sqlDB}, sqlRec},
		{"pgx", "pgx", "web.PgxStore.OrderTotal", "PgxStore", web.PgxStore{DB: pgxDB}, pgxRec},
	}
	routers := []struct {
		name          string
		new           func(web.Store) http.Handler
		order, nested string
	}{
		{"net/http", web.NewServeMux, "/orders/{id}", "/customers/{customer}/orders/{id}"},
		{"chi", web.NewChi, "/orders/{id}", "/customers/{customer}/orders/{id}"},
		{"gin", web.NewGin, "/orders/:id", "/customers/:customer/orders/:id"},
		{"echo", web.NewEcho, "/orders/:id", "/customers/:customer/orders/:id"},
		{"gorilla/mux", web.NewGorilla, "/orders/{id}", "/customers/{customer}/orders/{id}"},
	}
	for _, s := range stores {
		st := site{at(t, "web/store.go", s.marker), s.fn}
		for _, r := range routers {
			t.Run(s.name+"/"+r.name, func(t *testing.T) {
				srv := httptest.NewServer(r.new(s.store))
				defer srv.Close()
				s.rec.take("")
				getConcurrently(t, srv.URL, 25, "/orders/%d", "/customers/1/orders/%d")
				checkRoutes(t, s.rec.take("route_orders"), s.driver, st, 50, r.order, r.nested)
			})
		}
	}
}
