package shop_test

import (
	"context"
	"database/sql"
	"os"
	"testing"

	"github.com/acme/shop/catalog"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/pgxcommenter"
)

// TestPgxTagsReachPgStatStatements runs the pgx application through a
// pgxpool against a real Postgres and reads the recorded statements back. Set
// PILOT_PG_DSN to a database you own: the test resets that database's
// pg_stat_statements entries and leaves them for inspection.
func TestPgxTagsReachPgStatStatements(t *testing.T) {
	dsn := os.Getenv("PILOT_PG_DSN")
	if dsn == "" {
		t.Skip("PILOT_PG_DSN not set")
	}
	ctx := context.Background()
	admin, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	for _, q := range []string{
		"CREATE EXTENSION IF NOT EXISTS pg_stat_statements",
		"DROP TABLE IF EXISTS products",
		"CREATE TABLE products (id bigserial PRIMARY KEY, name text NOT NULL UNIQUE, stock int NOT NULL DEFAULT 0)",
		"SELECT pg_stat_statements_reset(0, (SELECT oid FROM pg_database WHERE datname = current_database()), 0)",
	} {
		if _, err := admin.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	c := &catalog.Catalog{DB: pgxcommenter.Wrap(pool)}
	ids, err := c.Import(ctx, "pen", "ink")
	if err != nil || len(ids) != 2 {
		t.Fatalf("Import = %v, %v", ids, err)
	}
	if err := c.Restock(ctx, ids[0], 5); err != nil {
		t.Fatal(err)
	}
	if p, err := c.ShowProduct(ctx, ids[0]); err != nil || p.Stock != 5 {
		t.Fatalf("ShowProduct = %+v, %v", p, err)
	}
	if names, err := c.ListProducts(ctx); err != nil || len(names) != 2 {
		t.Fatalf("ListProducts = %v, %v", names, err)
	}

	want := map[string]string{ // func_name -> file
		"catalog.(*Catalog).ShowProduct":  at(t, "catalog/catalog.go", "ShowProduct"),
		"catalog.(*Catalog).ListProducts": at(t, "catalog/catalog.go", "ListProducts"),
		"catalog.(*Catalog).Restock":      at(t, "catalog/catalog.go", "Restock"),
		"catalog.(*Catalog).Import":       at(t, "catalog/imports.go", "Import"),
		"catalog.findByName":              at(t, "catalog/imports.go", "findByName"),
	}
	got := map[string]string{}
	for _, q := range taggedStatements(t, admin) {
		t.Logf("%s", q)
		tg := tags(t, q)
		if tg["db_driver"] != "pgx" {
			t.Errorf("db_driver = %q in %q", tg["db_driver"], q)
		}
		got[tg["func_name"]] = tg["file"]
	}
	if len(got) != len(want) {
		t.Errorf("got %d tagged statements %v, want %d", len(got), got, len(want))
	}
	for fn, file := range want {
		if got[fn] != file {
			t.Errorf("func_name %s: file = %q, want %q", fn, got[fn], file)
		}
	}
}
