package pgxcommenter_test

import (
	"context"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/testapp/pgxdb"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/testapp/pgxhandlers"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/pgxcommenter"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
)

// The wrapper fits the interface generated query code declares, and its
// transactions are pgx.Tx, so generated WithTx accepts them.
var _ pgxdb.DBTX = (*pgxcommenter.DB)(nil)

const thisFile = "pgxcommenter/pgxcommenter_test.go"

// at returns "file:line" for the line carrying the marker "at:name"; file is
// relative to the module root, as the tag writes it.
func at(t *testing.T, file, name string) string {
	t.Helper()
	src, err := os.ReadFile("../" + file)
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

// tags decodes the trailing comment the way the analyzer does: undo \' then
// percent-decode.
func tags(t *testing.T, q string) map[string]string {
	t.Helper()
	end := strings.TrimSuffix(strings.TrimRight(q, " \n"), ";")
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

func expectTagged(t *testing.T, q, file, fn string) {
	t.Helper()
	got := tags(t, q)
	if got["db_driver"] != "pgx" || got["file"] != file || got["func_name"] != fn || len(got) != 3 {
		t.Errorf("statement %q\n got tags %v\nwant file=%s func_name=%s", q, got, file, fn)
	}
}

const testFunc = "pgxcommenter_test."

func TestTagsEveryMethodWithTheCallSite(t *testing.T) {
	ctx := context.Background()
	f := &fakePool{}
	db := pgxcommenter.Wrap(f)
	fn := testFunc + "TestTagsEveryMethodWithTheCallSite"

	db.Exec(ctx, "UPDATE t SET a = 1")          // at:exec
	db.Query(ctx, "SELECT a FROM t")            // at:query
	db.QueryRow(ctx, "SELECT a FROM t WHERE b") // at:queryRow
	b := &pgx.Batch{}
	b.Queue("SELECT 1 FROM t")
	b.Queue("SELECT 2 FROM t")
	db.SendBatch(ctx, b) // at:batch
	tx, _ := db.Begin(ctx)
	tx.Exec(ctx, "UPDATE t SET a = 2")       // at:txExec
	tx.Query(ctx, "SELECT b FROM t")         // at:txQuery
	tx.QueryRow(ctx, "SELECT c FROM t")      // at:txQueryRow
	tx.Prepare(ctx, "s1", "SELECT d FROM t") // at:txPrepare
	tb := &pgx.Batch{}
	tb.Queue("SELECT 3 FROM t")
	tx.SendBatch(ctx, tb) // at:txBatch
	nested, _ := tx.Begin(ctx)
	nested.Exec(ctx, "UPDATE t SET a = 3") // at:nested
	withOpts, _ := db.BeginTx(ctx, pgx.TxOptions{})
	withOpts.Exec(ctx, "UPDATE t SET a = 4")                                  // at:beginTx
	pgxcommenter.WrapTx(&fakeTx{fakeConn{f}}).Exec(ctx, "UPDATE t SET a = 5") // at:wrapTx

	want := []string{"exec", "query", "queryRow", "batch", "batch", "txExec", "txQuery", "txQueryRow", "txPrepare", "txBatch", "nested", "beginTx", "wrapTx"}
	calls := f.take()
	if len(calls) != len(want) {
		t.Fatalf("got %d statements, want %d: %v", len(calls), len(want), calls)
	}
	for i, c := range calls {
		expectTagged(t, c.sql, at(t, thisFile, want[i]), fn)
	}
	if !strings.HasPrefix(calls[8].sql, "PREPARE s1 AS SELECT d FROM t/*") {
		t.Errorf("prepared %q: the name must stay as given", calls[8].sql)
	}
}

func TestGeneratedQueryCodeNamesTheHandler(t *testing.T) {
	ctx := context.Background()
	f := &fakePool{}
	c := &pgxhandlers.Catalog{DB: pgxcommenter.Wrap(f)}
	const file = "internal/testapp/pgxhandlers/catalog.go"
	if err := c.ShowProduct(ctx, 1); err != nil {
		t.Fatal(err)
	}
	if err := c.Restock(ctx, 1, 5); err != nil {
		t.Fatal(err)
	}
	if err := c.Import(ctx, "pen", "ink"); err != nil {
		t.Fatal(err)
	}
	calls := f.take()
	want := []struct{ marker, fn string }{
		{"ShowProduct", "pgxhandlers.(*Catalog).ShowProduct"},
		{"Restock", "pgxhandlers.(*Catalog).Restock"},
		{"Import", "pgxhandlers.(*Catalog).Import"},
		{"Import", "pgxhandlers.(*Catalog).Import"},
	}
	if len(calls) != len(want) {
		t.Fatalf("got %d statements, want %d: %v", len(calls), len(want), calls)
	}
	for i, w := range want {
		expectTagged(t, calls[i].sql, at(t, file, w.marker), w.fn)
	}
}

func TestSemicolonStaysLastAndExistingCommentIsKept(t *testing.T) {
	ctx := context.Background()
	f := &fakePool{}
	db := pgxcommenter.Wrap(f)
	db.Exec(ctx, "SELECT 1 FROM t;  \n")
	db.Exec(ctx, "SELECT 1 FROM t /*mine*/")
	calls := f.take()
	if !strings.HasPrefix(calls[0].sql, "SELECT 1 FROM t/*db_driver='pgx'") || !strings.HasSuffix(calls[0].sql, "*/;") {
		t.Errorf("got %q, want the comment before the ';'", calls[0].sql)
	}
	if calls[1].sql != "SELECT 1 FROM t /*mine*/" {
		t.Errorf("got %q, want it unchanged", calls[1].sql)
	}
}

// pgx accepts a prepared statement's name in place of SQL text. Tagging the
// name would turn it into SQL that does not parse.
func TestStatementNamesAreNotTagged(t *testing.T) {
	ctx := context.Background()
	f := &fakePool{}
	db := pgxcommenter.Wrap(f)
	db.Exec(ctx, "get_product", 1)
	db.Query(ctx, "get_product", 1)
	db.QueryRow(ctx, "get_product", 1)
	b := &pgx.Batch{}
	b.Queue("get_product", 1)
	db.SendBatch(ctx, b)
	for _, c := range f.take() {
		if c.sql != "get_product" {
			t.Errorf("got %q, want the name unchanged", c.sql)
		}
	}
}

func TestPrepare(t *testing.T) {
	ctx := context.Background()
	f := &fakePool{}
	conn := pgxcommenter.Wrap(fakeConn{f})
	const q = "SELECT a FROM t WHERE b = $1"
	conn.Prepare(ctx, "by_b", q) // at:prepareNamed
	// pgx names a statement prepared with name == sql after its text.
	conn.Prepare(ctx, q, q) // at:prepareByText
	calls := f.take()
	named := strings.TrimPrefix(calls[0].sql, "PREPARE by_b AS ")
	expectTagged(t, named, at(t, thisFile, "prepareNamed"), testFunc+"TestPrepare")
	name, sql, _ := strings.Cut(strings.TrimPrefix(calls[1].sql, "PREPARE "), " AS ")
	if name != sql {
		t.Errorf("name %q, sql %q: want the same tagged text", name, sql)
	}
	expectTagged(t, sql, at(t, thisFile, "prepareByText"), testFunc+"TestPrepare")

	if _, err := pgxcommenter.Wrap(f).Prepare(ctx, "x", q); err == nil {
		t.Error("Prepare on a pool: want an error")
	}
	tx, _ := f.Begin(ctx)
	if _, err := pgxcommenter.Wrap(tx).BeginTx(ctx, pgx.TxOptions{}); err == nil {
		t.Error("BeginTx on a pgx.Tx: want an error")
	}
}

func TestCopyFromPassesThrough(t *testing.T) {
	f := &fakePool{}
	pgxcommenter.Wrap(f).CopyFrom(context.Background(), pgx.Identifier{"t"}, []string{"a"}, pgx.CopyFromRows(nil))
	if calls := f.take(); len(calls) != 1 || calls[0].sql != `COPY "t"` {
		t.Errorf("got %v", calls)
	}
}

// A QueryRewriter such as NamedArgs runs inside pgx, after the wrapper. The
// comment must come out of the rewrite, after the placeholders are replaced.
func TestQueryRewriterOutputIsTagged(t *testing.T) {
	ctx := context.Background()
	f := &fakePool{}
	db := pgxcommenter.Wrap(f)
	args := []any{pgx.NamedArgs{"name": "pen", "min": 2}}
	db.Query(ctx, "SELECT id FROM t WHERE name = @name AND stock >= @min;", args...)            // at:named
	db.Exec(ctx, "UPDATE t SET a = @a", pgx.QueryExecModeSimpleProtocol, pgx.NamedArgs{"a": 1}) // at:namedAfterMode
	b := &pgx.Batch{}
	b.Queue("SELECT id FROM t WHERE name = @name", pgx.NamedArgs{"name": "ink"})
	db.SendBatch(ctx, b)                                               // at:namedBatch
	db.QueryRow(ctx, "SELECT 1 FROM t", replaceSQL("SELECT 2 FROM t")) // at:replaced
	if _, ok := args[0].(pgx.NamedArgs); !ok {
		t.Errorf("the caller's argument slice was changed: %T", args[0])
	}

	fn := testFunc + "TestQueryRewriterOutputIsTagged"
	for i, c := range f.take() {
		opts := 0
		for opts < len(c.args) {
			if _, ok := c.args[opts].(pgx.QueryRewriter); ok {
				break
			}
			opts++
		}
		rw, ok := c.args[opts].(pgx.QueryRewriter)
		if !ok {
			t.Fatalf("statement %d: no rewriter in %v", i, c.args)
		}
		sql, out, err := rw.RewriteQuery(ctx, nil, c.sql, c.args[opts+1:])
		if err != nil {
			t.Fatal(err)
		}
		switch i {
		case 0:
			if !strings.HasPrefix(sql, "SELECT id FROM t WHERE name = $1 AND stock >= $2/*") || !strings.HasSuffix(sql, "*/;") || len(out) != 2 {
				t.Errorf("rewritten %q %v", sql, out)
			}
			expectTagged(t, sql, at(t, thisFile, "named"), fn)
		case 1:
			if c.args[0] != pgx.QueryExecModeSimpleProtocol {
				t.Errorf("the exec mode option moved: %v", c.args)
			}
			expectTagged(t, sql, at(t, thisFile, "namedAfterMode"), fn)
		case 2:
			if !strings.HasPrefix(sql, "SELECT id FROM t WHERE name = $1/*") {
				t.Errorf("rewritten %q", sql)
			}
			expectTagged(t, sql, at(t, thisFile, "namedBatch"), fn)
		case 3:
			if !strings.HasPrefix(sql, "SELECT 2 FROM t/*") {
				t.Errorf("rewritten %q", sql)
			}
			expectTagged(t, sql, at(t, thisFile, "replaced"), fn)
		}
	}
}

// replaceSQL is a QueryRewriter that discards the SQL it is given.
type replaceSQL string

func (r replaceSQL) RewriteQuery(_ context.Context, _ *pgx.Conn, _ string, args []any) (string, []any, error) {
	return string(r), args, nil
}

// Every call from one call site sends the same text, so pgx's statement
// cache, keyed by text, prepares it once.
func TestSameCallSiteSameText(t *testing.T) {
	ctx := context.Background()
	f := &fakePool{}
	db := pgxcommenter.Wrap(f)
	for i := 0; i < 3; i++ {
		db.Exec(ctx, "UPDATE t SET a = $1", i)
	}
	calls := f.take()
	if calls[0].sql != calls[1].sql || calls[1].sql != calls[2].sql {
		t.Errorf("texts differ: %v", calls)
	}
}

func TestRequestKeysComeFromTheContext(t *testing.T) {
	f := &fakePool{}
	db := pgxcommenter.Wrap(fakeConn{f})
	req := route.NewContext(context.Background(), "/products/:id", "PUT")
	db.Exec(req, "UPDATE t SET a = 1")
	db.Query(req, "SELECT a FROM t")
	db.QueryRow(req, "SELECT b FROM t")
	b := &pgx.Batch{}
	b.Queue("SELECT 1 FROM t")
	db.SendBatch(req, b)
	tx, _ := db.Begin(req)
	tx.Exec(req, "UPDATE t SET a = 2")
	db.Exec(context.Background(), "UPDATE t SET a = 3")
	// A prepared statement can outlive the request and run for another route.
	db.Prepare(req, "s1", "SELECT c FROM t")
	tx.Prepare(req, "s2", "SELECT d FROM t")
	calls := f.take()
	if len(calls) != 8 {
		t.Fatalf("got %d statements, want 8: %v", len(calls), calls)
	}
	for i, c := range calls {
		_, q, _ := strings.Cut(c.sql, " AS ")
		if !strings.HasPrefix(c.sql, "PREPARE ") {
			q = c.sql
		}
		tg := tags(t, q)
		want := [2]string{"/products/:id", "PUT"}
		if i >= 5 {
			want = [2]string{}
		}
		if g := [2]string{tg["route"], tg["method"]}; g != want {
			t.Errorf("%q: route and method %q, want %q", c.sql, g, want)
		}
		if tg["func_name"] != testFunc+"TestRequestKeysComeFromTheContext" {
			t.Errorf("%q: func_name %q", c.sql, tg["func_name"])
		}
	}
}

// An empty method, or an empty pattern, from route.NewContext is left out of
// the comment, never sent as an empty value.
func TestEmptyRequestValuesAreLeftOut(t *testing.T) {
	f := &fakePool{}
	db := pgxcommenter.Wrap(fakeConn{f})
	db.Exec(route.NewContext(context.Background(), "/products/:id", ""), "UPDATE t SET a = 1")
	db.Exec(route.NewContext(context.Background(), "", "PUT"), "UPDATE t SET a = 2")
	calls := f.take()
	if len(calls) != 2 {
		t.Fatalf("got %d statements, want 2: %v", len(calls), calls)
	}
	if q := calls[0].sql; !strings.HasSuffix(q, `',route='%2Fproducts%2F%3Aid'*/`) || strings.Contains(q, "method=") {
		t.Errorf("route without method: %q", q)
	}
	if q := calls[1].sql; strings.Contains(q, "method=") || strings.Contains(q, "route=") {
		t.Errorf("method without route: %q", q)
	}
}
