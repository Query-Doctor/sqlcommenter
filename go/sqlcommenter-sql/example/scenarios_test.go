package shop_test

import (
	"context"
	"database/sql"
	"sort"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	sqlcommenter "github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/pgxcommenter"
)

// The scenario tests below each read what Postgres stored, or what the driver
// sent, and compare every tag with the exact call site: file and line from an
// "at:" marker, and func_name.
//
// Two scenarios have no case here:
//   - Lazy loading: none of these ORMs loads a relation on access. GORM's
//     Preload, bun's Relation and ent's With* load eagerly, from the call
//     that asks for them (TestBunTagsNameTheApplication and
//     TestEntTagsNameTheApplication assert both statements).
//   - A statement an ORM sends with no application frame: GORM, sqlx, bun
//     and ent send nothing from goroutines of their own. The library that
//     does is in TestLibraryFramesAreNotTheCaller.

// site is a call site: the "file:line" of an "at:" marker and the func_name
// a statement sent from there must carry.
type site struct{ file, fn string }

func siteAt(t *testing.T, file, marker, fn string) site {
	t.Helper()
	return site{at(t, file, marker), fn}
}

// sent is one statement as the driver received it.
type sent struct {
	sql  string
	args []any
}

// sentRecorder is a pgx tracer that records the text and arguments of every
// statement pgx is asked to run, and the text of every statement it prepares.
type sentRecorder struct {
	mu       sync.Mutex
	queries  []sent
	prepares []string
}

func (r *sentRecorder) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.queries = append(r.queries, sent{d.SQL, d.Args})
	return ctx
}
func (r *sentRecorder) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}
func (r *sentRecorder) TracePrepareStart(ctx context.Context, _ *pgx.Conn, d pgx.TracePrepareStartData) context.Context {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.prepares = append(r.prepares, d.SQL)
	return ctx
}
func (r *sentRecorder) TracePrepareEnd(context.Context, *pgx.Conn, pgx.TracePrepareEndData) {}

// peek returns the statements sent since the last take whose text contains
// substr.
func (r *sentRecorder) peek(substr string) []sent {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []sent
	for _, s := range r.queries {
		if strings.Contains(s.sql, substr) {
			out = append(out, s)
		}
	}
	return out
}

// take returns the statements sent since the last take whose text contains
// substr, and clears the record.
func (r *sentRecorder) take(substr string) []sent {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []sent
	for _, s := range r.queries {
		if strings.Contains(s.sql, substr) {
			out = append(out, s)
		}
	}
	r.queries, r.prepares = nil, nil
	return out
}

// setupDB runs setup on an untagged connection after making sure
// pg_stat_statements exists, then resets this database's entries.
func setupDB(t *testing.T, setup ...string) *sql.DB {
	t.Helper()
	admin, err := sql.Open("pgx", pgDSN(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close() })
	setup = append([]string{"CREATE EXTENSION IF NOT EXISTS pg_stat_statements"}, setup...)
	for _, q := range setup {
		if _, err := admin.Exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	resetStatements(t, admin)
	return admin
}

// resetStatements empties this database's pg_stat_statements entries, and
// only this database's, so other databases on the server keep theirs.
func resetStatements(t *testing.T, admin *sql.DB) {
	t.Helper()
	if _, err := admin.Exec("SELECT pg_stat_statements_reset(0, (SELECT oid FROM pg_database WHERE datname = current_database()), 0)"); err != nil {
		t.Fatal(err)
	}
}

// openRecorded returns a database/sql pool wrapped the way an application
// wraps it, whose driver records what it sends. maxConns > 0 caps the pool,
// so one connection serves every call site in turn.
func openRecorded(t *testing.T, maxConns int) (*sql.DB, *sentRecorder) {
	t.Helper()
	pc, err := pgx.ParseConfig(pgDSN(t))
	if err != nil {
		t.Fatal(err)
	}
	rec := &sentRecorder{}
	pc.Tracer = rec
	db := sql.OpenDB(sqlcommenter.WrapConnector(stdlib.GetConnector(*pc)))
	if maxConns > 0 {
		db.SetMaxOpenConns(maxConns)
	}
	t.Cleanup(func() { db.Close() })
	return db, rec
}

// openPgx returns a pgx pool wrapped by pgxcommenter whose connections record
// what they send. maxConns > 0 caps the pool.
func openPgx(t *testing.T, maxConns int32) (*pgxcommenter.DB, *pgxpool.Pool, *sentRecorder) {
	t.Helper()
	cfg, err := pgxpool.ParseConfig(pgDSN(t))
	if err != nil {
		t.Fatal(err)
	}
	rec := &sentRecorder{}
	cfg.ConnConfig.Tracer = rec
	if maxConns > 0 {
		cfg.MaxConns = maxConns
	}
	pool, err := pgxpool.NewWithConfig(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pgxcommenter.Wrap(pool), pool, rec
}

// expectSite checks that q's comment holds exactly db_driver, the file and
// func_name of s, and route and method when route is not empty.
func expectSite(t *testing.T, q, driver string, s site, route, method string) {
	t.Helper()
	want := map[string]string{"db_driver": driver, "file": s.file, "func_name": s.fn}
	if route != "" {
		want["route"], want["method"] = route, method
	}
	got := tags(t, q)
	ok := len(got) == len(want)
	for k, v := range want {
		ok = ok && got[k] == v
	}
	if !ok {
		t.Errorf("statement %q\n got tags %v\nwant %v", q, got, want)
	}
}

// storedTagged returns this database's pg_stat_statements texts carrying our
// comment, sorted.
func storedTagged(t *testing.T, admin *sql.DB) []string {
	t.Helper()
	rows, err := admin.Query(`SELECT query FROM pg_stat_statements s
		JOIN pg_database d ON d.oid = s.dbid
		WHERE d.datname = current_database() AND query LIKE '%db_driver=%'`)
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
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	sort.Strings(out)
	return out
}

// checkStored reads what pg_stat_statements recorded with our comment and
// checks that every statement names one of want's call sites exactly, with no
// route, and that every call site sent at least one. It returns the
// statements.
func checkStored(t *testing.T, admin *sql.DB, driver string, want ...site) []string {
	t.Helper()
	byFile := map[string]site{}
	for _, s := range want {
		byFile[s.file] = s
	}
	seen := map[string]bool{}
	stmts := storedTagged(t, admin)
	for _, q := range stmts {
		t.Logf("stored: %s", q)
		file := tags(t, q)["file"]
		s, ok := byFile[file]
		if !ok {
			t.Errorf("statement from an unexpected call site %q: %s", file, q)
			continue
		}
		seen[file] = true
		expectSite(t, q, driver, s, "", "")
	}
	for _, s := range want {
		if !seen[s.file] {
			t.Errorf("no statement stored from %s (%s)", s.file, s.fn)
		}
	}
	return stmts
}
