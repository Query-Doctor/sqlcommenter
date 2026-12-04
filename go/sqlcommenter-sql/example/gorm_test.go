package shop_test

import (
	"context"
	"database/sql"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/acme/shop/accounts"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	sqlcommenter "github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// prepareRecorder records the text of every statement the driver prepares.
type prepareRecorder struct {
	mu  sync.Mutex
	sql []string
}

func (r *prepareRecorder) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	return ctx
}
func (r *prepareRecorder) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}
func (r *prepareRecorder) TracePrepareStart(ctx context.Context, _ *pgx.Conn, d pgx.TracePrepareStartData) context.Context {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sql = append(r.sql, d.SQL)
	return ctx
}
func (r *prepareRecorder) TracePrepareEnd(context.Context, *pgx.Conn, pgx.TracePrepareEndData) {}

// openGorm opens GORM on a tagged database/sql pool whose prepares are
// recorded, after recreating the accounts table and resetting this
// database's pg_stat_statements entries.
func openGorm(t *testing.T, cfg *gorm.Config, maxConns int) (*gorm.DB, *prepareRecorder, *sql.DB) {
	t.Helper()
	dsn := os.Getenv("PILOT_PG_DSN")
	if dsn == "" {
		t.Skip("PILOT_PG_DSN not set")
	}
	admin, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close() })
	for _, q := range []string{
		"CREATE EXTENSION IF NOT EXISTS pg_stat_statements",
		"DROP TABLE IF EXISTS accounts",
		"CREATE TABLE accounts (id bigserial PRIMARY KEY, email text NOT NULL UNIQUE, plan text NOT NULL)",
		"SELECT pg_stat_statements_reset(0, (SELECT oid FROM pg_database WHERE datname = current_database()), 0)",
	} {
		if _, err := admin.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	pc, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	rec := &prepareRecorder{}
	pc.Tracer = rec
	sqlDB := sql.OpenDB(sqlcommenter.WrapConnector(stdlib.GetConnector(*pc)))
	sqlDB.SetMaxOpenConns(maxConns)
	t.Cleanup(func() { sqlDB.Close() })
	cfg.Logger = logger.Discard
	gdb, err := gorm.Open(postgres.New(postgres.Config{Conn: sqlDB}), cfg)
	if err != nil {
		t.Fatal(err)
	}
	return gdb, rec, admin
}

// TestGormTagsReachPgStatStatements checks that First, Create and Raw().Scan
// are tagged with the application function, not a GORM frame.
func TestGormTagsReachPgStatStatements(t *testing.T) {
	gdb, _, admin := openGorm(t, &gorm.Config{}, 4)
	ctx := context.Background()
	repo := &accounts.Repo{DB: gdb}
	if _, err := repo.Open(ctx, "ada@acme.test", "pro"); err != nil {
		t.Fatal(err)
	}
	if a, err := repo.FindByEmail(ctx, "ada@acme.test"); err != nil || a.Plan != "pro" {
		t.Fatalf("FindByEmail = %+v, %v", a, err)
	}
	if counts, err := accounts.PlanCounts(ctx, gdb); err != nil || len(counts) != 1 || counts[0].N != 1 {
		t.Fatalf("PlanCounts = %+v, %v", counts, err)
	}

	want := map[string]string{
		"accounts.(*Repo).Open":        at(t, "accounts/accounts.go", "Open"),
		"accounts.(*Repo).FindByEmail": at(t, "accounts/accounts.go", "FindByEmail"),
		"accounts.PlanCounts":          at(t, "accounts/reports.go", "PlanCounts"),
	}
	got := map[string]string{}
	for _, q := range taggedStatements(t, admin) {
		t.Logf("%s", q)
		tg := tags(t, q)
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

// With PrepareStmt, GORM prepares each distinct SQL text once and reuses it
// from every call site, so a second call site sending the same SQL runs under
// the first one's tag. One connection keeps database/sql from preparing again
// elsewhere.
func TestGormPrepareStmtTagsTheFirstCallSite(t *testing.T) {
	gdb, rec, _ := openGorm(t, &gorm.Config{PrepareStmt: true}, 1)
	ctx := context.Background()
	repo := &accounts.Repo{DB: gdb}
	if _, err := repo.Open(ctx, "ada@acme.test", "pro"); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.FindByEmail(ctx, "ada@acme.test"); err != nil {
		t.Fatal(err)
	}
	if _, err := accounts.LookupByEmail(ctx, gdb, "ada@acme.test"); err != nil {
		t.Fatal(err)
	}
	if _, err := accounts.PlanCounts(ctx, gdb); err != nil {
		t.Fatal(err)
	}
	rec.mu.Lock()
	prepared := append([]string(nil), rec.sql...)
	rec.mu.Unlock()

	seen := map[string]bool{}
	for _, q := range prepared {
		if !strings.Contains(q, "func_name=") {
			continue
		}
		t.Logf("prepared: %s", q)
		seen[tags(t, q)["func_name"]] = true
	}
	for _, fn := range []string{"accounts.(*Repo).Open", "accounts.(*Repo).FindByEmail", "accounts.PlanCounts"} {
		if !seen[fn] {
			t.Errorf("no statement prepared under %s; saw %v", fn, seen)
		}
	}
	if seen["accounts.LookupByEmail"] {
		t.Errorf("LookupByEmail prepared its own statement; GORM was expected to reuse FindByEmail's")
	}
}

// taggedStatements returns this database's pg_stat_statements texts that
// carry a func_name tag.
func taggedStatements(t *testing.T, admin *sql.DB) []string {
	t.Helper()
	rows, err := admin.Query(`SELECT query FROM pg_stat_statements s
		JOIN pg_database d ON d.oid = s.dbid
		WHERE d.datname = current_database() AND query LIKE '%func_name%'`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var q string
		if err := rows.Scan(&q); err != nil {
			t.Fatal(err)
		}
		out = append(out, q)
	}
	return out
}
