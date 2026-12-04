// Package pgxcommenter tags every statement sent through pgx v5 used
// directly (a *pgxpool.Pool, a *pgx.Conn or a pgx.Tx) with the application
// function that issued it, as a trailing SQL comment:
//
//	SELECT 1/*db_driver='pgx',file='handlers%2Fusers.go%3A42',func_name='handlers.(*Server).GetUser'*/
//
// The tags and their format are the same as the database/sql wrapper's.
package pgxcommenter

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"sync"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/callsite"
)

// dbDriver is the fixed db_driver tag value naming this integration.
const dbDriver = "pgx"

var selfPackage = reflect.TypeOf(DB{}).PkgPath()

// Option configures the wrapper.
type Option func(*config)

type config struct {
	skipPrefixes []string
}

// WithSkipPackages skips frames from these import paths, and from packages
// below them, when looking for the function that issued a statement. Use it
// for repositories or other wrappers sitting between your code and pgx, so
// the tag names your function instead of theirs.
func WithSkipPackages(prefixes ...string) Option {
	return func(c *config) { c.skipPrefixes = append(c.skipPrefixes, prefixes...) }
}

// defaultResolver serves every wrapper made without options, so wrapping a
// conn or a transaction per request keeps the per-call-site cache instead of
// building a resolver, and an empty cache, each time.
var defaultResolver = sync.OnceValue(func() *callsite.Resolver { return buildResolver(nil) })

func newResolver(opts []Option) *callsite.Resolver {
	if len(opts) == 0 {
		return defaultResolver()
	}
	return buildResolver(opts)
}

func buildResolver(opts []Option) *callsite.Resolver {
	var c config
	for _, o := range opts {
		o(&c)
	}
	return callsite.New(callsite.Config{
		Driver:       dbDriver,
		SkipPackages: []string{selfPackage},
		// pgx, pgxpool and pgconn: pgx.BeginFunc, for one, calls Begin.
		SkipPrefixes: append([]string{"github.com/jackc"}, c.skipPrefixes...),
		// A query generator writes :batch queries to batch.go, not to a
		// .sql.go file.
		GeneratedFiles: []string{"batch.go"},
	})
}

// Querier is what Wrap needs. *pgxpool.Pool, *pgxpool.Conn, *pgx.Conn and
// pgx.Tx all satisfy it.
type Querier interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	SendBatch(ctx context.Context, b *pgx.Batch) pgx.BatchResults
	CopyFrom(ctx context.Context, tableName pgx.Identifier, columnNames []string, rowSrc pgx.CopyFromSource) (int64, error)
	Begin(ctx context.Context) (pgx.Tx, error)
}

// DB tags every statement it sends with the function that called it. It
// satisfies the DBTX interface a query generator writes for pgx/v5.
type DB struct {
	q Querier
	r *callsite.Resolver
}

// Wrap returns a DB sending every statement through q, tagged.
//
//	db := pgxcommenter.Wrap(pool)
//	queries := store.New(db)
func Wrap(q Querier, opts ...Option) *DB {
	return &DB{q: q, r: newResolver(opts)}
}

// WrapTx returns a transaction whose statements are tagged, for a pgx.Tx
// that did not come from DB.Begin.
func WrapTx(t pgx.Tx, opts ...Option) pgx.Tx {
	return &tx{Tx: t, r: newResolver(opts)}
}

// Unwrap returns the wrapped pool, conn or transaction.
func (db *DB) Unwrap() Querier { return db.q }

func (db *DB) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error) {
	sql, arguments = tagCall(sql, arguments, db.r.RequestComment(ctx, 1))
	return db.q.Exec(ctx, sql, arguments...)
}

func (db *DB) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	sql, args = tagCall(sql, args, db.r.RequestComment(ctx, 1))
	return db.q.Query(ctx, sql, args...)
}

func (db *DB) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	sql, args = tagCall(sql, args, db.r.RequestComment(ctx, 1))
	return db.q.QueryRow(ctx, sql, args...)
}

// SendBatch tags each queued statement with the function that called
// SendBatch.
func (db *DB) SendBatch(ctx context.Context, b *pgx.Batch) pgx.BatchResults {
	tagBatch(b, db.r.RequestComment(ctx, 1))
	return db.q.SendBatch(ctx, b)
}

// CopyFrom is passed through untagged: the COPY statement pgx builds is not
// application SQL.
func (db *DB) CopyFrom(ctx context.Context, tableName pgx.Identifier, columnNames []string, rowSrc pgx.CopyFromSource) (int64, error) {
	return db.q.CopyFrom(ctx, tableName, columnNames, rowSrc)
}

// Begin starts a transaction (a savepoint when DB wraps a pgx.Tx) whose
// statements are tagged.
func (db *DB) Begin(ctx context.Context) (pgx.Tx, error) {
	t, err := db.q.Begin(ctx)
	if err != nil {
		return nil, err
	}
	return &tx{Tx: t, r: db.r}, nil
}

// BeginTx starts a transaction with options whose statements are tagged. The
// wrapped Querier must have BeginTx, as a pool or a conn does.
func (db *DB) BeginTx(ctx context.Context, opts pgx.TxOptions) (pgx.Tx, error) {
	b, ok := db.q.(interface {
		BeginTx(context.Context, pgx.TxOptions) (pgx.Tx, error)
	})
	if !ok {
		return nil, errors.New("pgxcommenter: BeginTx needs a pool or a conn; a pgx.Tx can only Begin")
	}
	t, err := b.BeginTx(ctx, opts)
	if err != nil {
		return nil, err
	}
	return &tx{Tx: t, r: db.r}, nil
}

// Prepare prepares sql tagged with the function that called Prepare. The
// wrapped Querier must have Prepare, as a conn or a transaction does. The
// request's route and method are left out: the statement can outlive the
// request and run for another route.
func (db *DB) Prepare(ctx context.Context, name, sql string) (*pgconn.StatementDescription, error) {
	p, ok := db.q.(interface {
		Prepare(context.Context, string, string) (*pgconn.StatementDescription, error)
	})
	if !ok {
		return nil, errors.New("pgxcommenter: Prepare needs a conn or a transaction; a pool cannot prepare")
	}
	name, sql = tagPrepare(name, sql, db.r.Comment(1))
	return p.Prepare(ctx, name, sql)
}

// tx is a transaction whose statements are tagged. Commit, Rollback,
// CopyFrom, LargeObjects and Conn go to the wrapped transaction unchanged.
type tx struct {
	pgx.Tx
	r *callsite.Resolver
}

func (t *tx) Begin(ctx context.Context) (pgx.Tx, error) {
	n, err := t.Tx.Begin(ctx)
	if err != nil {
		return nil, err
	}
	return &tx{Tx: n, r: t.r}, nil
}

func (t *tx) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error) {
	sql, arguments = tagCall(sql, arguments, t.r.RequestComment(ctx, 1))
	return t.Tx.Exec(ctx, sql, arguments...)
}

func (t *tx) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	sql, args = tagCall(sql, args, t.r.RequestComment(ctx, 1))
	return t.Tx.Query(ctx, sql, args...)
}

func (t *tx) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	sql, args = tagCall(sql, args, t.r.RequestComment(ctx, 1))
	return t.Tx.QueryRow(ctx, sql, args...)
}

func (t *tx) SendBatch(ctx context.Context, b *pgx.Batch) pgx.BatchResults {
	tagBatch(b, t.r.RequestComment(ctx, 1))
	return t.Tx.SendBatch(ctx, b)
}

func (t *tx) Prepare(ctx context.Context, name, sql string) (*pgconn.StatementDescription, error) {
	name, sql = tagPrepare(name, sql, t.r.Comment(1))
	return t.Tx.Prepare(ctx, name, sql)
}

// tag appends comment to sql, unless sql already ends with a comment or is
// a prepared statement's name.
func tag(sql, comment string) string {
	if statementName(sql) || callsite.HasTrailingComment(sql) {
		return sql
	}
	return callsite.AppendComment(sql, comment)
}

// statementName reports whether sql may be the name of a prepared statement,
// which pgx accepts in place of SQL text. A name has no whitespace; a
// statement worth tagging does.
func statementName(sql string) bool {
	return strings.IndexFunc(sql, func(r rune) bool {
		return r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '\f' || r == '\v'
	}) < 0
}

// tagCall tags a statement and its arguments as pgx reads them: leading
// option arguments, then the query arguments. A QueryRewriter among the
// options rewrites the SQL after this wrapper has seen it, so instead of
// tagging the SQL, the rewriter is wrapped to tag what it returns.
func tagCall(sql string, args []any, comment string) (string, []any) {
	for i, a := range args {
		switch a := a.(type) {
		case pgx.QueryExecMode, pgx.QueryResultFormats, pgx.QueryResultFormatsByOID:
			continue
		case taggingRewriter:
			return sql, args
		case pgx.QueryRewriter:
			// Copy: args may be the caller's own slice, passed with "...".
			out := append([]any(nil), args...)
			out[i] = taggingRewriter{QueryRewriter: a, comment: comment}
			return sql, out
		}
		break
	}
	return tag(sql, comment), args
}

// tagBatch tags each queued statement. The batch is changed in place, as
// pgx itself does when it sends it.
func tagBatch(b *pgx.Batch, comment string) {
	if b == nil {
		return
	}
	for _, qq := range b.QueuedQueries {
		qq.SQL, qq.Arguments = tagCall(qq.SQL, qq.Arguments, comment)
	}
}

// tagPrepare tags the SQL of a statement being prepared. pgx names a
// statement prepared with name == sql after its text, and finds it again by
// that text, so the name is tagged with it.
func tagPrepare(name, sql, comment string) (string, string) {
	tagged := tag(sql, comment)
	if name == sql {
		name = tagged
	}
	return name, tagged
}

// taggingRewriter runs the application's QueryRewriter, such as
// pgx.NamedArgs, then tags the SQL it returns.
type taggingRewriter struct {
	pgx.QueryRewriter
	comment string
}

func (t taggingRewriter) RewriteQuery(ctx context.Context, conn *pgx.Conn, sql string, args []any) (string, []any, error) {
	sql, args, err := t.QueryRewriter.RewriteQuery(ctx, conn, sql, args)
	if err != nil {
		return sql, args, err
	}
	return tag(sql, t.comment), args, nil
}
