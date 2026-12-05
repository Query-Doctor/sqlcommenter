package pgxcommenter_test

import (
	"context"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/pgxcommenter"
)

const pgFile = "pgxcommenter/postgres_test.go"

// prepareRecorder records the text of every statement pgx prepares, which is
// the text after any QueryRewriter ran.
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

func (r *prepareRecorder) take() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := r.sql
	r.sql = nil
	return out
}

// connect opens a real connection with a temporary products table, or skips
// without PILOT_PG_DSN (see pgDSN).
func connect(t *testing.T) (*pgx.Conn, *prepareRecorder) {
	t.Helper()
	dsn := pgDSN(t)
	ctx := context.Background()
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	rec := &prepareRecorder{}
	cfg.Tracer = rec
	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close(ctx) })
	if _, err := conn.Exec(ctx, "CREATE TEMP TABLE products (id bigint PRIMARY KEY, name text NOT NULL, stock int NOT NULL)"); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Exec(ctx, "INSERT INTO products VALUES (1, 'pen', 3), (2, 'ink', 0)"); err != nil {
		t.Fatal(err)
	}
	rec.take()
	return conn, rec
}

// Against Postgres: NamedArgs placeholders still bind, and the tag reaches
// the statement pgx prepares, after the rewrite.
func TestPostgresNamedArgs(t *testing.T) {
	conn, rec := connect(t)
	ctx := context.Background()
	db := pgxcommenter.Wrap(conn)
	fn := testFunc + "TestPostgresNamedArgs"

	var id int64
	if err := db.QueryRow(ctx, "SELECT id FROM products WHERE name = @name AND stock >= @min;", pgx.NamedArgs{"name": "pen", "min": 1}).Scan(&id); err != nil || id != 1 { // at:pgNamed
		t.Fatalf("id = %d, err = %v", id, err)
	}
	prepared := rec.take()
	if len(prepared) != 1 || !strings.HasPrefix(prepared[0], "SELECT id FROM products WHERE name = $1 AND stock >= $2/*") {
		t.Fatalf("prepared %q", prepared)
	}
	expectTagged(t, prepared[0], at(t, pgFile, "pgNamed"), fn)

	// The simple protocol interpolates arguments into the text pgx sends.
	if err := db.QueryRow(ctx, "SELECT id FROM products WHERE name = @name", pgx.QueryExecModeSimpleProtocol, pgx.NamedArgs{"name": "ink"}).Scan(&id); err != nil || id != 2 {
		t.Fatalf("simple protocol: id = %d, err = %v", id, err)
	}

	b := &pgx.Batch{}
	b.Queue("UPDATE products SET stock = stock + @n WHERE id = @id", pgx.NamedArgs{"n": 1, "id": 2})
	b.Queue("SELECT stock FROM products WHERE id = $1", 2)
	br := db.SendBatch(ctx, b) // at:pgBatch
	if _, err := br.Exec(); err != nil {
		t.Fatal(err)
	}
	var stock int
	if err := br.QueryRow().Scan(&stock); err != nil || stock != 1 {
		t.Fatalf("stock = %d, err = %v", stock, err)
	}
	if err := br.Close(); err != nil {
		t.Fatal(err)
	}
	// pgx prepares a batch's statements without its prepare tracer; the
	// server lists them.
	rows, _ := conn.Query(ctx, "SELECT statement FROM pg_prepared_statements WHERE statement LIKE 'UPDATE %' OR statement LIKE 'SELECT stock %' ORDER BY statement DESC")
	prepared, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if len(prepared) != 2 || !strings.HasPrefix(prepared[0], "UPDATE products SET stock = stock + $1 WHERE id = $2/*") {
		t.Fatalf("prepared %q", prepared)
	}
	for _, p := range prepared {
		expectTagged(t, p, at(t, pgFile, "pgBatch"), fn)
	}
}

// Against Postgres: a statement prepared through the wrapper is tagged at
// Prepare, and running it by name still works.
func TestPostgresPreparedStatements(t *testing.T) {
	conn, rec := connect(t)
	ctx := context.Background()
	db := pgxcommenter.Wrap(conn)
	fn := testFunc + "TestPostgresPreparedStatements"

	const q = "SELECT name FROM products WHERE id = $1"
	if _, err := db.Prepare(ctx, "product_name", q); err != nil { // at:pgPrepare
		t.Fatal(err)
	}
	prepared := rec.take()
	if len(prepared) != 1 {
		t.Fatalf("prepared %q", prepared)
	}
	expectTagged(t, prepared[0], at(t, pgFile, "pgPrepare"), fn)
	var name string
	if err := db.QueryRow(ctx, "product_name", 1).Scan(&name); err != nil || name != "pen" {
		t.Fatalf("by name: %q, %v", name, err)
	}
	b := &pgx.Batch{}
	b.Queue("product_name", 2)
	br := db.SendBatch(ctx, b)
	if err := br.QueryRow().Scan(&name); err != nil || name != "ink" {
		t.Fatalf("by name in a batch: %q, %v", name, err)
	}
	if err := br.Close(); err != nil {
		t.Fatal(err)
	}
	if got := rec.take(); len(got) != 0 {
		t.Errorf("running by name prepared again: %q", got)
	}

	// Prepared under its own text, then run from another call site: the
	// other site's text differs, so pgx prepares that too, and both work.
	if _, err := db.Prepare(ctx, q, q); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(ctx, q, 1).Scan(&name); err != nil || name != "pen" {
		t.Fatalf("by text: %q, %v", name, err)
	}
	if got := rec.take(); len(got) != 2 || got[0] == got[1] {
		t.Errorf("prepared %q", got)
	}
}

// Against Postgres: transactions and savepoints from the wrapper stay tagged,
// and commit.
func TestPostgresTransactions(t *testing.T) {
	conn, rec := connect(t)
	ctx := context.Background()
	db := pgxcommenter.Wrap(conn)
	fn := testFunc + "TestPostgresTransactions"

	tx, err := db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.Serializable})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, "UPDATE products SET stock = $1 WHERE id = 1", 10); err != nil { // at:pgTx
		t.Fatal(err)
	}
	sp, err := tx.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sp.Exec(ctx, "UPDATE products SET stock = $1 WHERE id = 2", 20); err != nil { // at:pgSavepoint
		t.Fatal(err)
	}
	if err := sp.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	prepared := rec.take()
	if len(prepared) != 2 {
		t.Fatalf("prepared %q", prepared)
	}
	expectTagged(t, prepared[0], at(t, pgFile, "pgTx"), fn)
	expectTagged(t, prepared[1], at(t, pgFile, "pgSavepoint"), fn)
	var a, b int
	if err := conn.QueryRow(ctx, "SELECT (SELECT stock FROM products WHERE id = 1), (SELECT stock FROM products WHERE id = 2)").Scan(&a, &b); err != nil || a != 10 || b != 0 {
		t.Fatalf("stock = %d, %d, err = %v", a, b, err)
	}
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
