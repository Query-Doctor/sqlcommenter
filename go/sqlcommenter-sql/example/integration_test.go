package shop_test

import (
	"context"
	"database/sql"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/acme/shop/handlers"
	_ "github.com/jackc/pgx/v5/stdlib"
	sqlcommenter "github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql"
)

// TestTagsReachPgStatStatements runs the application against a real Postgres
// with pg_stat_statements and reads the recorded statements back. Set
// PILOT_PG_DSN to a database you own: the test resets that database's
// pg_stat_statements entries and leaves them for inspection.
func TestTagsReachPgStatStatements(t *testing.T) {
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
		"DROP TABLE IF EXISTS orders, users",
		"CREATE TABLE users (id bigint PRIMARY KEY, name text NOT NULL, order_count int NOT NULL DEFAULT 0)",
		"CREATE TABLE orders (id bigserial PRIMARY KEY, user_id bigint NOT NULL REFERENCES users, total int NOT NULL)",
		"INSERT INTO users (id, name) VALUES (1, 'ada'), (2, 'grace')",
		// Scoped to this database so other databases on the server keep theirs.
		"SELECT pg_stat_statements_reset(0, (SELECT oid FROM pg_database WHERE datname = current_database()), 0)",
	} {
		if _, err := admin.ExecContext(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}

	db, err := sqlcommenter.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &handlers.Server{DB: db}
	if _, err := s.ShowUser(ctx, 1); err != nil {
		t.Fatal(err)
	}
	if names, err := s.ListUsers(ctx); err != nil || len(names) != 2 {
		t.Fatalf("ListUsers = %v, %v", names, err)
	}
	if err := s.PlaceOrder(ctx, 1, 5); err != nil {
		t.Fatal(err)
	}
	if err := s.RefreshCounts(ctx); err != nil {
		t.Fatal(err)
	}
	if err := s.PruneOrders(ctx, 1); err != nil {
		t.Fatal(err)
	}

	want := map[string]string{ // func_name -> file
		"handlers.(*Server).ShowUser":      at(t, "handlers/users.go", "ShowUser"),
		"handlers.(*Server).ListUsers":     at(t, "handlers/users.go", "ListUsers"),
		"handlers.(*Server).RefreshCounts": at(t, "handlers/users.go", "RefreshCounts"),
		"handlers.insertOrder":             at(t, "handlers/orders.go", "insertOrder"),
		"handlers.(*Server).PruneOrders":   at(t, "handlers/orders.go", "PruneOrders"),
	}
	rows, err := admin.QueryContext(ctx, `SELECT query FROM pg_stat_statements s
		JOIN pg_database d ON d.oid = s.dbid
		WHERE d.datname = current_database() AND query LIKE '%func_name%'`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	got := map[string]string{}
	for rows.Next() {
		var q string
		if err := rows.Scan(&q); err != nil {
			t.Fatal(err)
		}
		tg := tags(t, q)
		t.Logf("%s", q)
		if tg["db_driver"] != "database/sql" {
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

// at returns "file:line" for the line in file carrying the marker "at:name".
func at(t *testing.T, file, name string) string {
	t.Helper()
	src, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	for i, l := range strings.Split(string(src), "\n") {
		if strings.HasSuffix(l, "// at:"+name) {
			return file + ":" + strconv.Itoa(i+1)
		}
	}
	t.Fatalf("no marker at:%s in %s", name, file)
	return ""
}

// tags decodes the trailing comment the way the analyzer does.
func tags(t *testing.T, q string) map[string]string {
	t.Helper()
	end := strings.TrimSuffix(strings.TrimSpace(q), ";")
	start := strings.LastIndex(end, "/*")
	if start < 0 || !strings.HasSuffix(end, "*/") {
		t.Fatalf("no trailing comment in %q", q)
	}
	out := map[string]string{}
	for _, kv := range strings.Split(end[start+2:len(end)-2], ",") {
		k, v, _ := strings.Cut(kv, "=")
		dv, err := url.PathUnescape(strings.ReplaceAll(strings.Trim(v, "'"), `\'`, "'"))
		if err != nil {
			t.Fatalf("bad encoding in %q", q)
		}
		out[k] = dv
	}
	return out
}
