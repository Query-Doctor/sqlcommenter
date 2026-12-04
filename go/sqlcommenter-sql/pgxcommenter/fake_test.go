package pgxcommenter_test

import (
	"context"
	"sync"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// call is one statement a fake received, as the wrapper handed it on.
type call struct {
	sql  string
	args []any
}

// fakePool records what it is sent and does no I/O. Like a *pgxpool.Pool it
// has no Prepare.
type fakePool struct {
	mu    sync.Mutex
	calls []call
}

func (f *fakePool) add(sql string, args []any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, call{sql, args})
}

// take returns the recorded calls and clears them.
func (f *fakePool) take() []call {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := f.calls
	f.calls = nil
	return out
}

func (f *fakePool) Exec(_ context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	f.add(sql, args)
	return pgconn.CommandTag{}, nil
}

func (f *fakePool) Query(_ context.Context, sql string, args ...any) (pgx.Rows, error) {
	f.add(sql, args)
	return nil, nil
}

func (f *fakePool) QueryRow(_ context.Context, sql string, args ...any) pgx.Row {
	f.add(sql, args)
	return fakeRow{}
}

func (f *fakePool) SendBatch(_ context.Context, b *pgx.Batch) pgx.BatchResults {
	for _, qq := range b.QueuedQueries {
		f.add(qq.SQL, qq.Arguments)
	}
	return fakeBatchResults{}
}

func (f *fakePool) CopyFrom(_ context.Context, table pgx.Identifier, _ []string, _ pgx.CopyFromSource) (int64, error) {
	f.add("COPY "+table.Sanitize(), nil)
	return 0, nil
}

func (f *fakePool) Begin(context.Context) (pgx.Tx, error) { return &fakeTx{fakeConn{f}}, nil }

func (f *fakePool) BeginTx(context.Context, pgx.TxOptions) (pgx.Tx, error) {
	return &fakeTx{fakeConn{f}}, nil
}

// fakeConn adds Prepare, as a *pgx.Conn has.
type fakeConn struct{ *fakePool }

func (f fakeConn) Prepare(_ context.Context, name, sql string) (*pgconn.StatementDescription, error) {
	f.add("PREPARE "+name+" AS "+sql, nil)
	return &pgconn.StatementDescription{Name: name, SQL: sql}, nil
}

// fakeTx is a pgx.Tx over the same recorder. Like pgx's own, it has no
// BeginTx.
type fakeTx struct{ c fakeConn }

var _ pgx.Tx = (*fakeTx)(nil)

func (f *fakeTx) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	return f.c.Exec(ctx, sql, args...)
}

func (f *fakeTx) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	return f.c.Query(ctx, sql, args...)
}

func (f *fakeTx) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	return f.c.QueryRow(ctx, sql, args...)
}

func (f *fakeTx) SendBatch(ctx context.Context, b *pgx.Batch) pgx.BatchResults {
	return f.c.SendBatch(ctx, b)
}

func (f *fakeTx) CopyFrom(ctx context.Context, table pgx.Identifier, cols []string, src pgx.CopyFromSource) (int64, error) {
	return f.c.CopyFrom(ctx, table, cols, src)
}

func (f *fakeTx) Prepare(ctx context.Context, name, sql string) (*pgconn.StatementDescription, error) {
	return f.c.Prepare(ctx, name, sql)
}

func (f *fakeTx) Begin(context.Context) (pgx.Tx, error) { return &fakeTx{f.c}, nil }
func (f *fakeTx) Commit(context.Context) error          { return nil }
func (f *fakeTx) Rollback(context.Context) error        { return nil }
func (f *fakeTx) LargeObjects() pgx.LargeObjects        { return pgx.LargeObjects{} }
func (f *fakeTx) Conn() *pgx.Conn                       { return nil }

type fakeRow struct{}

func (fakeRow) Scan(...any) error { return nil }

type fakeBatchResults struct{}

func (fakeBatchResults) Exec() (pgconn.CommandTag, error) { return pgconn.CommandTag{}, nil }
func (fakeBatchResults) Query() (pgx.Rows, error)         { return nil, nil }
func (fakeBatchResults) QueryRow() pgx.Row                { return fakeRow{} }
func (fakeBatchResults) Close() error                     { return nil }
