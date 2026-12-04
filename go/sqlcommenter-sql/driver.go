package sqlcommenter

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"reflect"

	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/callsite"
)

// Option configures the wrapper.
type Option func(*config)

type config struct {
	skipPrefixes []string
}

// WithSkipPackages skips frames from these import paths, and from packages
// below them, when looking for the function that issued a statement. Use it
// for query builders, repositories or other wrappers sitting between your code
// and database/sql, so the tag names your function instead of theirs.
func WithSkipPackages(prefixes ...string) Option {
	return func(c *config) { c.skipPrefixes = append(c.skipPrefixes, prefixes...) }
}

type commenter struct {
	r *callsite.Resolver
}

func newCommenter(opts []Option, wrapped ...any) *commenter {
	var c config
	for _, o := range opts {
		o(&c)
	}
	var pkgs []string
	for _, w := range wrapped {
		pkgs = append(pkgs, typePackage(w))
	}
	return &commenter{r: newResolver(pkgs, c.skipPrefixes)}
}

func typePackage(v any) string {
	t := reflect.TypeOf(v)
	for t != nil && t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t == nil {
		return ""
	}
	return t.PkgPath()
}

// tag appends the caller comment unless the statement already ends with one.
// It must be called directly from the conn method database/sql invoked.
func (c *commenter) tag(query string) string {
	return c.r.Tag(query, 2)
}

// tagRequest is tag with the route and method of the request ctx carries.
// Prepare does not use it: a prepared statement can outlive the request
// that prepared it, and run for another route.
func (c *commenter) tagRequest(ctx context.Context, query string) string {
	return c.r.TagRequest(ctx, query, 2)
}

// WrapConnector returns a connector whose connections tag every statement.
//
//	db := sql.OpenDB(sqlcommenter.WrapConnector(connector))
func WrapConnector(c driver.Connector, opts ...Option) driver.Connector {
	cm := newCommenter(opts, c, c.Driver())
	return &connector{Connector: c, c: cm, drv: &wrappedDriver{Driver: c.Driver(), c: cm}}
}

// WrapDriver returns a driver whose connections tag every statement, for use
// with sql.Register.
func WrapDriver(d driver.Driver, opts ...Option) driver.Driver {
	return &wrappedDriver{Driver: d, c: newCommenter(opts, d)}
}

// Open opens a database by registered driver name and data source name, like
// sql.Open, with every statement tagged.
func Open(driverName, dataSourceName string, opts ...Option) (*sql.DB, error) {
	db, err := sql.Open(driverName, dataSourceName)
	if err != nil {
		return nil, err
	}
	d := db.Driver()
	if err := db.Close(); err != nil {
		return nil, err
	}
	var c driver.Connector
	if dc, ok := d.(driver.DriverContext); ok {
		if c, err = dc.OpenConnector(dataSourceName); err != nil {
			return nil, err
		}
	} else {
		c = dsnConnector{dsn: dataSourceName, d: d}
	}
	return sql.OpenDB(WrapConnector(c, opts...)), nil
}

type dsnConnector struct {
	dsn string
	d   driver.Driver
}

func (c dsnConnector) Connect(context.Context) (driver.Conn, error) { return c.d.Open(c.dsn) }
func (c dsnConnector) Driver() driver.Driver                        { return c.d }

type connector struct {
	driver.Connector
	c   *commenter
	drv driver.Driver
}

func (c *connector) Connect(ctx context.Context) (driver.Conn, error) {
	cn, err := c.Connector.Connect(ctx)
	if err != nil {
		return nil, err
	}
	return &conn{Conn: cn, c: c.c}, nil
}

func (c *connector) Driver() driver.Driver { return c.drv }

// Close closes the wrapped connector if it holds resources; sql.DB.Close
// calls it.
func (c *connector) Close() error {
	if cl, ok := c.Connector.(io.Closer); ok {
		return cl.Close()
	}
	return nil
}

type wrappedDriver struct {
	driver.Driver
	c *commenter
}

func (d *wrappedDriver) Open(name string) (driver.Conn, error) {
	cn, err := d.Driver.Open(name)
	if err != nil {
		return nil, err
	}
	return &conn{Conn: cn, c: d.c}, nil
}

func (d *wrappedDriver) OpenConnector(name string) (driver.Connector, error) {
	var c driver.Connector = dsnConnector{dsn: name, d: d.Driver}
	if dc, ok := d.Driver.(driver.DriverContext); ok {
		var err error
		if c, err = dc.OpenConnector(name); err != nil {
			return nil, err
		}
	}
	return &connector{Connector: c, c: d.c, drv: d}, nil
}

// conn tags the text of every statement it sends. It always offers the
// context variants and falls back to the driver's older interfaces itself, so
// database/sql never bypasses it.
type conn struct {
	driver.Conn
	c *commenter
}

var (
	_ driver.ConnPrepareContext = (*conn)(nil)
	_ driver.ExecerContext      = (*conn)(nil)
	_ driver.QueryerContext     = (*conn)(nil)
	_ driver.ConnBeginTx        = (*conn)(nil)
	_ driver.Pinger             = (*conn)(nil)
	_ driver.SessionResetter    = (*conn)(nil)
	_ driver.Validator          = (*conn)(nil)
	_ driver.NamedValueChecker  = (*conn)(nil)
)

// Unwrap returns the driver's own connection, for code that type-asserts it
// inside sql.Conn.Raw.
func (c *conn) Unwrap() driver.Conn { return c.Conn }

func (c *conn) Prepare(query string) (driver.Stmt, error) {
	return c.Conn.Prepare(c.c.tag(query))
}

func (c *conn) PrepareContext(ctx context.Context, query string) (driver.Stmt, error) {
	query = c.c.tag(query)
	if p, ok := c.Conn.(driver.ConnPrepareContext); ok {
		return p.PrepareContext(ctx, query)
	}
	si, err := c.Conn.Prepare(query)
	if err == nil {
		select {
		default:
		case <-ctx.Done():
			si.Close()
			return nil, ctx.Err()
		}
	}
	return si, err
}

func (c *conn) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	if e, ok := c.Conn.(driver.ExecerContext); ok {
		return e.ExecContext(ctx, c.c.tagRequest(ctx, query), args)
	}
	if e, ok := c.Conn.(driver.Execer); ok {
		dargs, err := namedValueToValue(args)
		if err != nil {
			return nil, err
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return e.Exec(c.c.tagRequest(ctx, query), dargs)
	}
	// database/sql then prepares the statement, which PrepareContext tags.
	return nil, driver.ErrSkip
}

func (c *conn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	if q, ok := c.Conn.(driver.QueryerContext); ok {
		return q.QueryContext(ctx, c.c.tagRequest(ctx, query), args)
	}
	if q, ok := c.Conn.(driver.Queryer); ok {
		dargs, err := namedValueToValue(args)
		if err != nil {
			return nil, err
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return q.Query(c.c.tagRequest(ctx, query), dargs)
	}
	return nil, driver.ErrSkip
}

func (c *conn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if b, ok := c.Conn.(driver.ConnBeginTx); ok {
		return b.BeginTx(ctx, opts)
	}
	if opts.Isolation != driver.IsolationLevel(sql.LevelDefault) {
		return nil, errors.New("sql: driver does not support non-default isolation level")
	}
	if opts.ReadOnly {
		return nil, errors.New("sql: driver does not support read-only transactions")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return c.Conn.Begin()
}

func (c *conn) Ping(ctx context.Context) error {
	if p, ok := c.Conn.(driver.Pinger); ok {
		return p.Ping(ctx)
	}
	return nil
}

func (c *conn) ResetSession(ctx context.Context) error {
	if r, ok := c.Conn.(driver.SessionResetter); ok {
		return r.ResetSession(ctx)
	}
	return nil
}

func (c *conn) IsValid() bool {
	if v, ok := c.Conn.(driver.Validator); ok {
		return v.IsValid()
	}
	return true
}

func (c *conn) CheckNamedValue(nv *driver.NamedValue) error {
	if n, ok := c.Conn.(driver.NamedValueChecker); ok {
		return n.CheckNamedValue(nv)
	}
	// database/sql falls back to its default conversion.
	return driver.ErrSkip
}

func namedValueToValue(named []driver.NamedValue) ([]driver.Value, error) {
	dargs := make([]driver.Value, len(named))
	for n, param := range named {
		if len(param.Name) > 0 {
			return nil, errors.New("sql: driver does not support the use of Named Parameters")
		}
		dargs[n] = param.Value
	}
	return dargs, nil
}
