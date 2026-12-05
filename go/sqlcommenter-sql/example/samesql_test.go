package shop_test

import (
	"context"
	"database/sql"
	"sort"
	"strings"
	"testing"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/acme/shop/billing"
	"github.com/acme/shop/ent"
	"github.com/acme/shop/ent/customer"
	"github.com/jackc/pgx/v5"
	"github.com/jmoiron/sqlx"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/pgxcommenter"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// The same SQL from two call sites, on a pool capped at one connection, so
// that connection serves both sites in turn and its statement cache sees both.
// pgx, under database/sql too, prepares and caches each statement by its
// text, comment included. The checks:
//   - the driver is sent each call site's own text, every time;
//   - the connection holds one prepared statement per call site, so a cached
//     statement never runs under the other site's tag;
//   - pg_stat_statements, which ignores comments when it groups statements,
//     keeps one entry with the first call site's text (SPEC.md section 3).

const sameFile = "samesql_test.go"

type widget struct {
	bun.BaseModel `bun:"table:widgets"`

	ID   int64  `bun:"id,pk" gorm:"primaryKey"`
	Name string `bun:"name"`
}

func (widget) TableName() string { return "widgets" }

func sqlWidgetA(ctx context.Context, db *sql.DB) error {
	var name string
	return db.QueryRowContext(ctx, "SELECT name FROM widgets WHERE id = $1", 1).Scan(&name) // at:sqlA
}

func sqlWidgetB(ctx context.Context, db *sql.DB) error {
	var name string
	return db.QueryRowContext(ctx, "SELECT name FROM widgets WHERE id = $1", 1).Scan(&name) // at:sqlB
}

func pgxWidgetA(ctx context.Context, db *pgxcommenter.DB) error {
	var name string
	return db.QueryRow(ctx, "SELECT name FROM widgets WHERE id = $1", 1).Scan(&name) // at:pgxA
}

func pgxWidgetB(ctx context.Context, db *pgxcommenter.DB) error {
	var name string
	return db.QueryRow(ctx, "SELECT name FROM widgets WHERE id = $1", 1).Scan(&name) // at:pgxB
}

func gormWidgetA(ctx context.Context, db *gorm.DB) error {
	return db.WithContext(ctx).First(&widget{}, 1).Error // at:gormA
}

func gormWidgetB(ctx context.Context, db *gorm.DB) error {
	return db.WithContext(ctx).First(&widget{}, 1).Error // at:gormB
}

func sqlxWidgetA(ctx context.Context, db *sqlx.DB) error {
	var name string
	return db.GetContext(ctx, &name, "SELECT name FROM widgets WHERE id = $1", 1) // at:sqlxA
}

func sqlxWidgetB(ctx context.Context, db *sqlx.DB) error {
	var name string
	return db.GetContext(ctx, &name, "SELECT name FROM widgets WHERE id = $1", 1) // at:sqlxB
}

func bunWidgetA(ctx context.Context, db *bun.DB) error {
	return db.NewSelect().Model(&widget{}).Where("id = ?", 1).Scan(ctx) // at:bunA
}

func bunWidgetB(ctx context.Context, db *bun.DB) error {
	return db.NewSelect().Model(&widget{}).Where("id = ?", 1).Scan(ctx) // at:bunB
}

func entCustomerA(ctx context.Context, client *ent.Client) error {
	_, err := client.Customer.Query().Where(customer.Email("ada@acme.test")).Only(ctx) // at:entA
	return err
}

func entCustomerB(ctx context.Context, client *ent.Client) error {
	_, err := client.Customer.Query().Where(customer.Email("ada@acme.test")).Only(ctx) // at:entB
	return err
}

func TestSameSQLFromTwoCallSites(t *testing.T) {
	ctx := context.Background()
	widgets := []string{
		"DROP TABLE IF EXISTS widgets",
		"CREATE TABLE widgets (id bigint PRIMARY KEY, name text NOT NULL)",
		"INSERT INTO widgets VALUES (1, 'bolt')",
	}
	cases := []struct {
		name, driver, table string
		setup               []string
		// open returns the two call sites and the texts prepared on the one
		// connection.
		open                       func(t *testing.T) (a, b func() error, prepared func() []string, rec *sentRecorder)
		fnA, fnB, markerA, markerB string
	}{
		{"database/sql", "database/sql", "widgets", widgets, func(t *testing.T) (func() error, func() error, func() []string, *sentRecorder) {
			db, rec := openRecorded(t, 1)
			return func() error { return sqlWidgetA(ctx, db) }, func() error { return sqlWidgetB(ctx, db) }, preparedOn(t, db), rec
		}, "shop_test.sqlWidgetA", "shop_test.sqlWidgetB", "sqlA", "sqlB"},
		{"pgx", "pgx", "widgets", widgets, func(t *testing.T) (func() error, func() error, func() []string, *sentRecorder) {
			db, pool, rec := openPgx(t, 1)
			prepared := func() []string {
				rows, err := pool.Query(ctx, "SELECT statement FROM pg_prepared_statements")
				if err != nil {
					t.Fatal(err)
				}
				defer rows.Close()
				var out []string
				for rows.Next() {
					var s string
					if err := rows.Scan(&s); err != nil {
						t.Fatal(err)
					}
					out = append(out, s)
				}
				return out
			}
			return func() error { return pgxWidgetA(ctx, db) }, func() error { return pgxWidgetB(ctx, db) }, prepared, rec
		}, "shop_test.pgxWidgetA", "shop_test.pgxWidgetB", "pgxA", "pgxB"},
		{"GORM", "database/sql", "widgets", widgets, func(t *testing.T) (func() error, func() error, func() []string, *sentRecorder) {
			db, rec := openRecorded(t, 1)
			gdb, err := gorm.Open(postgres.New(postgres.Config{Conn: db}), &gorm.Config{Logger: logger.Discard})
			if err != nil {
				t.Fatal(err)
			}
			return func() error { return gormWidgetA(ctx, gdb) }, func() error { return gormWidgetB(ctx, gdb) }, preparedOn(t, db), rec
		}, "shop_test.gormWidgetA", "shop_test.gormWidgetB", "gormA", "gormB"},
		{"sqlx", "database/sql", "widgets", widgets, func(t *testing.T) (func() error, func() error, func() []string, *sentRecorder) {
			db, rec := openRecorded(t, 1)
			xdb := sqlx.NewDb(db, "pgx")
			return func() error { return sqlxWidgetA(ctx, xdb) }, func() error { return sqlxWidgetB(ctx, xdb) }, preparedOn(t, db), rec
		}, "shop_test.sqlxWidgetA", "shop_test.sqlxWidgetB", "sqlxA", "sqlxB"},
		{"bun", "database/sql", "widgets", widgets, func(t *testing.T) (func() error, func() error, func() []string, *sentRecorder) {
			db, rec := openRecorded(t, 1)
			bdb := bun.NewDB(db, pgdialect.New())
			return func() error { return bunWidgetA(ctx, bdb) }, func() error { return bunWidgetB(ctx, bdb) }, preparedOn(t, db), rec
		}, "shop_test.bunWidgetA", "shop_test.bunWidgetB", "bunA", "bunB"},
		{"ent", "database/sql", "customers", []string{"DROP TABLE IF EXISTS invoices, customers"}, func(t *testing.T) (func() error, func() error, func() []string, *sentRecorder) {
			db, rec := openRecorded(t, 1)
			client := ent.NewClient(ent.Driver(entsql.OpenDB(dialect.Postgres, db)))
			if err := billing.Migrate(ctx, client); err != nil {
				t.Fatal(err)
			}
			if _, err := client.Customer.Create().SetEmail("ada@acme.test").Save(ctx); err != nil {
				t.Fatal(err)
			}
			return func() error { return entCustomerA(ctx, client) }, func() error { return entCustomerB(ctx, client) }, preparedOn(t, db), rec
		}, "shop_test.entCustomerA", "shop_test.entCustomerB", "entA", "entB"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			admin := setupDB(t, c.setup...)
			callA, callB, prepared, rec := c.open(t)
			// Drop what setting up (ent's migration) sent and stored.
			resetStatements(t, admin)
			rec.take("")
			a := siteAt(t, sameFile, c.markerA, c.fnA)
			b := siteAt(t, sameFile, c.markerB, c.fnB)

			order := []site{a, b, a, b}
			for _, s := range order {
				call := callA
				if s == b {
					call = callB
				}
				if err := call(); err != nil {
					t.Fatal(err)
				}
			}

			// Each call sent its own call site's text.
			var sentQ []string
			for _, q := range rec.take(c.table) {
				if strings.Contains(q.sql, "db_driver=") {
					sentQ = append(sentQ, q.sql)
				}
			}
			if len(sentQ) != len(order) {
				t.Fatalf("sent %q, want %d statements", sentQ, len(order))
			}
			for i, q := range sentQ {
				expectSite(t, q, c.driver, order[i], "", "")
			}

			// The connection prepared one statement per call site for this
			// SQL.
			body := sentQ[0][:strings.LastIndex(sentQ[0], "/*")]
			var mine []string
			for _, p := range prepared() {
				if i := strings.LastIndex(p, "/*"); i >= 0 && p[:i] == body {
					mine = append(mine, p)
				}
			}
			if len(mine) != 2 {
				t.Fatalf("prepared on the connection: %q, want one statement per call site", mine)
			}
			got := map[string]bool{}
			for _, p := range mine {
				got[tags(t, p)["file"]] = true
			}
			if !got[a.file] || !got[b.file] {
				t.Errorf("prepared %q, want one from %s and one from %s", mine, a.file, b.file)
			}

			// pg_stat_statements keeps the first call site's text only.
			var stored []string
			for _, q := range storedTagged(t, admin) {
				if strings.Contains(q, c.table) {
					stored = append(stored, q)
				}
			}
			if len(stored) != 1 {
				t.Fatalf("stored %q, want one entry", stored)
			}
			expectSite(t, stored[0], c.driver, a, "", "")
		})
	}
}

// preparedOn lists the statements prepared on db's one connection.
func preparedOn(t *testing.T, db *sql.DB) func() []string {
	return func() []string {
		t.Helper()
		rows, err := db.Query("SELECT statement FROM pg_prepared_statements")
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var out []string
		for rows.Next() {
			var s string
			if err := rows.Scan(&s); err != nil {
				t.Fatal(err)
			}
			out = append(out, s)
		}
		return out
	}
}

func prepareWidgetName(ctx context.Context, db *sql.DB) (*sql.Stmt, error) {
	return db.PrepareContext(ctx, "SELECT name FROM widgets WHERE id = $1") // at:stmtPrepare
}

func widgetNameVia(ctx context.Context, stmt *sql.Stmt) error {
	var name string
	return stmt.QueryRowContext(ctx, 1).Scan(&name) // at:stmtRun
}

// A statement prepared once and run from another call site carries the
// prepare site's tag, on the connection it was prepared on: the run executes
// the statement Postgres already parsed, so there is no text the run site
// could change. This is a limit of prepared statements, pinned here;
// TestReprepareOnAnotherConnNamesTheExecSite covers the run on another
// connection, which prepares again from the run site.
func TestPreparedStatementKeepsThePrepareSite(t *testing.T) {
	ctx := context.Background()
	admin := setupDB(t,
		"DROP TABLE IF EXISTS widgets",
		"CREATE TABLE widgets (id bigint PRIMARY KEY, name text NOT NULL)",
		"INSERT INTO widgets VALUES (1, 'bolt')",
	)
	db, rec := openRecorded(t, 1)
	stmt, err := prepareWidgetName(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	defer stmt.Close()
	prepareSite := siteAt(t, sameFile, "stmtPrepare", "shop_test.prepareWidgetName")
	rec.mu.Lock()
	prepares := append([]string(nil), rec.prepares...)
	rec.mu.Unlock()
	if len(prepares) != 1 {
		t.Fatalf("prepared %q, want one statement", prepares)
	}
	expectSite(t, prepares[0], "database/sql", prepareSite, "", "")
	rec.take("")

	for range 2 {
		if err := widgetNameVia(ctx, stmt); err != nil {
			t.Fatal(err)
		}
	}
	rec.mu.Lock()
	if len(rec.prepares) != 0 {
		t.Errorf("running prepared again: %q", rec.prepares)
	}
	rec.mu.Unlock()
	runs := rec.take("widgets")
	if len(runs) != 2 {
		t.Fatalf("ran %q, want two runs", runs)
	}
	for _, q := range runs {
		expectSite(t, q.sql, "database/sql", prepareSite, "", "")
	}
	checkStored(t, admin, "database/sql", prepareSite)
}

// One call site serving two routes on one connection: the statement cache,
// keyed by text, holds one statement per route, so a cached statement never
// runs under the other route's tags.
func TestStatementCacheKeepsRoutesApart(t *testing.T) {
	ctx := context.Background()
	for _, c := range []struct {
		name, driver string
		open         func(t *testing.T) (run func(context.Context) error, prepared func() []string)
		s            site
	}{
		{"database/sql", "database/sql", func(t *testing.T) (func(context.Context) error, func() []string) {
			db, _ := openRecorded(t, 1)
			return func(ctx context.Context) error { return sqlWidgetA(ctx, db) }, preparedOn(t, db)
		}, siteAt(t, sameFile, "sqlA", "shop_test.sqlWidgetA")},
		{"pgx", "pgx", func(t *testing.T) (func(context.Context) error, func() []string) {
			db, pool, _ := openPgx(t, 1)
			return func(ctx context.Context) error { return pgxWidgetA(ctx, db) }, func() []string {
				rows, err := pool.Query(ctx, "SELECT statement FROM pg_prepared_statements")
				if err != nil {
					t.Fatal(err)
				}
				out, err := pgx.CollectRows(rows, pgx.RowTo[string])
				if err != nil {
					t.Fatal(err)
				}
				return out
			}
		}, siteAt(t, sameFile, "pgxA", "shop_test.pgxWidgetA")},
	} {
		t.Run(c.name, func(t *testing.T) {
			setupDB(t,
				"DROP TABLE IF EXISTS widgets",
				"CREATE TABLE widgets (id bigint PRIMARY KEY, name text NOT NULL)",
				"INSERT INTO widgets VALUES (1, 'bolt')",
			)
			run, prepared := c.open(t)
			a := route.NewContext(ctx, "/widgets/{id}", "GET")
			b := route.NewContext(ctx, "/shops/{shop}/widgets/{id}", "GET")
			for _, rctx := range []context.Context{a, b, a, b} {
				if err := run(rctx); err != nil {
					t.Fatal(err)
				}
			}
			var mine []string
			for _, p := range prepared() {
				if strings.HasPrefix(p, "SELECT name FROM widgets WHERE id = $1/*") {
					mine = append(mine, p)
				}
			}
			if len(mine) != 2 {
				t.Fatalf("prepared %q, want one statement per route", mine)
			}
			sort.Strings(mine)
			expectSite(t, mine[0], c.driver, c.s, "/shops/{shop}/widgets/{id}", "GET")
			expectSite(t, mine[1], c.driver, c.s, "/widgets/{id}", "GET")
		})
	}
}
