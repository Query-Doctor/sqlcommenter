package shop_test

import (
	"database/sql"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	sqlcommenter "github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql"
)

// openTagged runs setup on an untagged connection, resets this database's
// pg_stat_statements entries, and returns a pool wrapped the way an
// application would wrap it, plus the untagged connection.
func openTagged(t *testing.T, setup ...string) (tagged, admin *sql.DB) {
	t.Helper()
	dsn := pgDSN(t)
	admin, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close() })
	setup = append([]string{"CREATE EXTENSION IF NOT EXISTS pg_stat_statements"}, setup...)
	setup = append(setup, "SELECT pg_stat_statements_reset(0, (SELECT oid FROM pg_database WHERE datname = current_database()), 0)")
	for _, q := range setup {
		if _, err := admin.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	pc, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	tagged = sql.OpenDB(sqlcommenter.WrapConnector(stdlib.GetConnector(*pc)))
	t.Cleanup(func() { tagged.Close() })
	return tagged, admin
}

// checkTags reads back every statement this database recorded with our
// comment and checks that each names one of want's functions at its file and
// line, that each of want's functions sent at least one, and that none fell
// back to db_driver alone. It returns the statements.
func checkTags(t *testing.T, admin *sql.DB, want map[string]string) []string {
	t.Helper()
	rows, err := admin.Query(`SELECT query FROM pg_stat_statements s
		JOIN pg_database d ON d.oid = s.dbid
		WHERE d.datname = current_database() AND query LIKE '%db_driver=%'`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	seen := map[string]bool{}
	for rows.Next() {
		var q string
		if err := rows.Scan(&q); err != nil {
			t.Fatal(err)
		}
		t.Logf("%s", q)
		out = append(out, q)
		tg := tags(t, q)
		fn, ok := tg["func_name"]
		switch {
		case !ok:
			t.Errorf("no application frame: %s", q)
		case want[fn] == "":
			t.Errorf("func_name %q is not an application function: %s", fn, q)
		case tg["file"] != want[fn]:
			t.Errorf("func_name %s: file = %q, want %q", fn, tg["file"], want[fn])
		}
		seen[fn] = true
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	for fn := range want {
		if !seen[fn] {
			t.Errorf("no statement tagged %s", fn)
		}
	}
	return out
}

// statementsLike returns the recorded statements containing substr.
func statementsLike(stmts []string, substr string) []string {
	var out []string
	for _, q := range stmts {
		if strings.Contains(q, substr) {
			out = append(out, q)
		}
	}
	return out
}

// pgDSN returns PILOT_PG_DSN. Without it the test skips, unless
// SQLCOMMENTER_REQUIRE_PG is set, as CI sets it: there a missing database
// fails the run instead of turning it green.
func pgDSN(t *testing.T) string {
	t.Helper()
	dsn := os.Getenv("PILOT_PG_DSN")
	switch {
	case dsn != "":
		return dsn
	case os.Getenv("SQLCOMMENTER_REQUIRE_PG") != "":
		t.Fatal("SQLCOMMENTER_REQUIRE_PG is set but PILOT_PG_DSN is not")
	default:
		t.Skip("PILOT_PG_DSN not set")
	}
	return ""
}
