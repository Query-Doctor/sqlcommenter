package sqlcommenter_test

import (
	"context"
	"database/sql"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"

	sqlcommenter "github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/fakedriver"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/testapp/handlers"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route"
)

const testFunc = "sqlcommenter-sql_test."

func openFake(t *testing.T, legacy bool, opts ...sqlcommenter.Option) (*sql.DB, *fakedriver.Recorder) {
	t.Helper()
	rec := &fakedriver.Recorder{}
	db := sql.OpenDB(sqlcommenter.WrapConnector(&fakedriver.Connector{Rec: rec, Legacy: legacy}, opts...))
	t.Cleanup(func() { db.Close() })
	return db, rec
}

// at returns "file:line" for the line in file carrying the marker "at:name".
func at(t *testing.T, file, name string) string {
	t.Helper()
	src, err := os.ReadFile(file)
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
		v = strings.ReplaceAll(strings.Trim(v, "'"), `\'`, "'")
		dk, err1 := url.PathUnescape(k)
		dv, err2 := url.PathUnescape(v)
		if err1 != nil || err2 != nil {
			t.Fatalf("bad encoding in %q", q)
		}
		out[dk] = dv
	}
	return out
}

func expectTagged(t *testing.T, q, file, fn string) {
	t.Helper()
	got := tags(t, q)
	if got["db_driver"] != "database/sql" || got["file"] != file || got["func_name"] != fn || len(got) != 3 {
		t.Errorf("statement %q\n got tags %v\nwant file=%s func_name=%s", q, got, file, fn)
	}
}

func TestTagsEveryPathWithTheCallSite(t *testing.T) {
	ctx := context.Background()
	for _, legacy := range []bool{false, true} {
		db, rec := openFake(t, legacy)
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		cn, err := db.Conn(ctx)
		if err != nil {
			t.Fatal(err)
		}
		calls := []struct {
			name string
			run  func()
		}{
			{"Exec", func() { db.Exec("SELECT 1") }},                                   // at:Exec
			{"ExecContext", func() { db.ExecContext(ctx, "SELECT 2") }},                // at:ExecContext
			{"Query", func() { db.Query("SELECT 3") }},                                 // at:Query
			{"QueryContext", func() { db.QueryContext(ctx, "SELECT 4") }},              // at:QueryContext
			{"QueryRow", func() { db.QueryRow("SELECT 5").Scan() }},                    // at:QueryRow
			{"QueryRowContext", func() { db.QueryRowContext(ctx, "SELECT 6").Scan() }}, // at:QueryRowContext
			{"Prepare", func() { db.Prepare("SELECT 7") }},                             // at:Prepare
			{"PrepareContext", func() { db.PrepareContext(ctx, "SELECT 8") }},          // at:PrepareContext
			{"TxExec", func() { tx.Exec("SELECT 9") }},                                 // at:TxExec
			{"TxQueryContext", func() { tx.QueryContext(ctx, "SELECT 10") }},           // at:TxQueryContext
			{"TxQueryRow", func() { tx.QueryRow("SELECT 11").Scan() }},                 // at:TxQueryRow
			{"TxPrepare", func() { tx.Prepare("SELECT 12") }},                          // at:TxPrepare
			{"ConnExecContext", func() { cn.ExecContext(ctx, "SELECT 13") }},           // at:ConnExecContext
		}
		for _, c := range calls {
			c.run()
			got := rec.Take()
			if len(got) != 1 {
				t.Fatalf("legacy=%v %s: recorded %q, want one statement", legacy, c.name, got)
			}
			expectTagged(t, got[0], at(t, "driver_test.go", c.name), testFunc+"TestTagsEveryPathWithTheCallSite")
		}
		tx.Rollback()
		cn.Close()
	}
}

func TestGeneratedQueryCodeIsSkipped(t *testing.T) {
	db, rec := openFake(t, false)
	if err := (&handlers.Server{DB: db}).ShowUser(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	got := rec.Take()
	expectTagged(t, got[0], at(t, "internal/testapp/handlers/users.go", "ShowUser"), "handlers.(*Server).ShowUser")
	if !strings.HasPrefix(got[0], "-- name: GetUser :one\nSELECT id, name FROM users WHERE id = $1\n/*") {
		t.Errorf("statement text changed: %q", got[0])
	}
}

func TestNestedHelperIsTheCaller(t *testing.T) {
	db, rec := openFake(t, false)
	if err := (&handlers.Server{DB: db}).ShowProfile(context.Background()); err != nil {
		t.Fatal(err)
	}
	expectTagged(t, rec.Take()[0], at(t, "internal/testapp/handlers/profile.go", "loadProfile"), "handlers.loadProfile")
}

func TestGoroutineNamesEnclosingFunctionAndKeepsSemicolonLast(t *testing.T) {
	db, rec := openFake(t, false)
	if err := (&handlers.Server{DB: db}).Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := rec.Take()[0]
	expectTagged(t, got, at(t, "internal/testapp/handlers/users.go", "Refresh"), "handlers.(*Server).Refresh")
	if !strings.HasPrefix(got, "REFRESH MATERIALIZED VIEW user_stats/*") || !strings.HasSuffix(got, "*/;") {
		t.Errorf("comment not placed before the semicolon: %q", got)
	}
}

func TestSkipPackagesOption(t *testing.T) {
	db, rec := openFake(t, false, sqlcommenter.WithSkipPackages("github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/testapp"))
	if err := (&handlers.Server{DB: db}).ShowProfile(context.Background()); err != nil { // at:SkipPackages
		t.Fatal(err)
	}
	expectTagged(t, rec.Take()[0], at(t, "driver_test.go", "SkipPackages"), testFunc+"TestSkipPackagesOption")
}

func TestExistingTrailingCommentIsKept(t *testing.T) {
	db, rec := openFake(t, false)
	for _, q := range []string{"SELECT 1 /*mine*/", "SELECT 1 /*mine*/;"} {
		db.Exec(q)
		if got := rec.Take()[0]; got != q {
			t.Errorf("got %q, want %q unchanged", got, q)
		}
	}
}

func TestSameCallSiteSameText(t *testing.T) {
	db, rec := openFake(t, false)
	s := &handlers.Server{DB: db}
	var seen []string
	for range 3 {
		s.ShowProfile(context.Background())
		seen = append(seen, rec.Take()[0])
	}
	if seen[0] != seen[1] || seen[1] != seen[2] {
		t.Errorf("text varies across calls: %q", seen)
	}
}

// A statement prepared with DB.Prepare is prepared again, lazily, on any other
// connection it runs on. database/sql does that from the Exec call, so the
// second preparation names the Exec site, not the Prepare site.
func TestReprepareOnAnotherConnNamesTheExecSite(t *testing.T) {
	db, rec := openFake(t, false)
	stmt, err := db.Prepare("SELECT 1") // at:ReprepareA
	if err != nil {
		t.Fatal(err)
	}
	tx, err := db.Begin() // holds the connection the statement was prepared on
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	stmt.Exec() // at:ReprepareB
	got := rec.Take()
	if len(got) != 2 {
		t.Fatalf("recorded %q, want two preparations", got)
	}
	fn := testFunc + "TestReprepareOnAnotherConnNamesTheExecSite"
	expectTagged(t, got[0], at(t, "driver_test.go", "ReprepareA"), fn)
	expectTagged(t, got[1], at(t, "driver_test.go", "ReprepareB"), fn)
}

func TestOpenAndWrapDriver(t *testing.T) {
	rec := &fakedriver.Recorder{}
	sql.Register("fake-open", fakedriver.Driver{C: &fakedriver.Connector{Rec: rec}})
	db, err := sqlcommenter.Open("fake-open", "")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.Exec("SELECT 1") // at:Open
	expectTagged(t, rec.Take()[0], at(t, "driver_test.go", "Open"), testFunc+"TestOpenAndWrapDriver")

	sql.Register("fake-wrapped", sqlcommenter.WrapDriver(fakedriver.Driver{C: &fakedriver.Connector{Rec: rec}}))
	db2, err := sql.Open("fake-wrapped", "")
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	db2.Exec("SELECT 2") // at:WrapDriver
	expectTagged(t, rec.Take()[0], at(t, "driver_test.go", "WrapDriver"), testFunc+"TestOpenAndWrapDriver")
}

// One program counter covers several frames when calls are inlined; the cache
// keyed by PC must still pick the right one.
func TestInlinedCallers(t *testing.T) {
	db, rec := openFake(t, false)
	s := &handlers.Server{DB: db}
	for range 2 { // the second pass is served from the cache
		if err := s.Touch(context.Background(), 1); err != nil {
			t.Fatal(err)
		}
		got := rec.Take()
		expectTagged(t, got[0], at(t, "internal/testapp/handlers/users.go", "Touch"), "handlers.(*Server).Touch")
		expectTagged(t, got[1], at(t, "internal/testapp/handlers/users.go", "countUsers"), "handlers.countUsers")
	}
}

func TestRequestKeysComeFromTheContext(t *testing.T) {
	db, rec := openFake(t, false)
	req := route.NewContext(context.Background(), "/users/{id}", "GET")
	tx, err := db.BeginTx(req, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	db.ExecContext(req, "SELECT 1")
	db.QueryRowContext(req, "SELECT 2").Scan()
	tx.QueryContext(req, "SELECT 3")
	db.ExecContext(context.Background(), "SELECT 4")
	// A prepared statement can outlive the request and run for another route.
	db.PrepareContext(req, "SELECT 5")
	got := rec.Take()
	if len(got) != 5 {
		t.Fatalf("recorded %q, want five statements", got)
	}
	for i, q := range got {
		tg := tags(t, q)
		want := [2]string{"/users/{id}", "GET"}
		if i >= 3 {
			want = [2]string{}
		}
		if g := [2]string{tg["route"], tg["method"]}; g != want {
			t.Errorf("%q: route and method %q, want %q", q, g, want)
		}
		if tg["func_name"] != testFunc+"TestRequestKeysComeFromTheContext" {
			t.Errorf("%q: func_name %q", q, tg["func_name"])
		}
	}
	if !strings.HasSuffix(got[0], `,method='GET',route='%2Fusers%2F%7Bid%7D'*/`) {
		t.Errorf("keys not sorted after func_name: %q", got[0])
	}

	// A driver with no Execer or Queryer: database/sql prepares every
	// statement, so none carries the request.
	legacy, lrec := openFake(t, true)
	legacy.ExecContext(req, "SELECT 1")
	legacy.QueryRowContext(req, "SELECT 2").Scan()
	for _, q := range lrec.Take() {
		if tg := tags(t, q); tg["route"] != "" || tg["method"] != "" {
			t.Errorf("%q: want no route or method from a prepared statement", q)
		}
	}
}

// An empty method, or an empty pattern, from route.NewContext is left out of
// the comment, never sent as an empty value.
func TestEmptyRequestValuesAreLeftOut(t *testing.T) {
	db, rec := openFake(t, false)
	db.ExecContext(route.NewContext(context.Background(), "/users/{id}", ""), "SELECT 1")
	db.ExecContext(route.NewContext(context.Background(), "", "GET"), "SELECT 2")
	got := rec.Take()
	if len(got) != 2 {
		t.Fatalf("recorded %q, want two statements", got)
	}
	if !strings.HasSuffix(got[0], `',route='%2Fusers%2F%7Bid%7D'*/`) || strings.Contains(got[0], "method=") {
		t.Errorf("route without method: %q", got[0])
	}
	if strings.Contains(got[1], "method=") || strings.Contains(got[1], "route=") {
		t.Errorf("method without route: %q", got[1])
	}
}
