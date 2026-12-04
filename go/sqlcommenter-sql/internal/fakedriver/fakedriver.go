// Package fakedriver is a database/sql driver that records the SQL text it
// receives and returns no rows.
package fakedriver

import (
	"context"
	"database/sql/driver"
	"io"
	"sync"
)

// Recorder collects the statements a connection received, in order.
type Recorder struct {
	mu  sync.Mutex
	sql []string
}

func (r *Recorder) add(q string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sql = append(r.sql, q)
}

// Take returns the recorded statements and clears them.
func (r *Recorder) Take() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := r.sql
	r.sql = nil
	return out
}

// Connector opens recording connections. With Legacy set, connections
// implement only driver.Conn, so database/sql prepares every statement.
type Connector struct {
	Rec    *Recorder
	Legacy bool
}

func (c *Connector) Connect(context.Context) (driver.Conn, error) {
	if c.Legacy {
		return &legacyConn{rec: c.Rec}, nil
	}
	return &Conn{legacyConn{rec: c.Rec}}, nil
}

func (c *Connector) Driver() driver.Driver { return Driver{C: c} }

// Driver opens connections from C.
type Driver struct{ C *Connector }

func (d Driver) Open(string) (driver.Conn, error) { return d.C.Connect(context.Background()) }

type legacyConn struct{ rec *Recorder }

func (c *legacyConn) Prepare(q string) (driver.Stmt, error) {
	c.rec.add(q)
	return stmt{}, nil
}
func (c *legacyConn) Close() error              { return nil }
func (c *legacyConn) Begin() (driver.Tx, error) { return tx{}, nil }

// Conn implements the context interfaces a modern driver offers.
type Conn struct{ legacyConn }

func (c *Conn) PrepareContext(_ context.Context, q string) (driver.Stmt, error) {
	return c.Prepare(q)
}

func (c *Conn) ExecContext(_ context.Context, q string, _ []driver.NamedValue) (driver.Result, error) {
	c.rec.add(q)
	return driver.RowsAffected(0), nil
}

func (c *Conn) QueryContext(_ context.Context, q string, _ []driver.NamedValue) (driver.Rows, error) {
	c.rec.add(q)
	return rows{}, nil
}

func (c *Conn) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) { return tx{}, nil }

type stmt struct{}

func (stmt) Close() error                               { return nil }
func (stmt) NumInput() int                              { return -1 }
func (stmt) Exec([]driver.Value) (driver.Result, error) { return driver.RowsAffected(0), nil }
func (stmt) Query([]driver.Value) (driver.Rows, error)  { return rows{}, nil }

type rows struct{}

func (rows) Columns() []string         { return []string{"x"} }
func (rows) Close() error              { return nil }
func (rows) Next([]driver.Value) error { return io.EOF }

type tx struct{}

func (tx) Commit() error   { return nil }
func (tx) Rollback() error { return nil }
