package callsite

import (
	"runtime"
	"testing"
)

func TestFuncName(t *testing.T) {
	// Inputs are names Go 1.27 prints for these shapes.
	cases := map[string]string{
		"main.main": "main.main",
		"github.com/acme/shop/handlers.ListUsers":        "handlers.ListUsers",
		"github.com/acme/shop/handlers.(*Server).Get":    "handlers.(*Server).Get",
		"github.com/acme/shop/handlers.Server.Get":       "handlers.Server.Get",
		"github.com/acme/shop/handlers.Get.func1":        "handlers.Get",
		"github.com/acme/shop/handlers.Get.func3.1":      "handlers.Get",
		"github.com/acme/shop/handlers.Get.gowrap2":      "handlers.Get",
		"github.com/acme/shop/handlers.Get.deferwrap1":   "handlers.Get",
		"github.com/acme/shop/handlers.(*Server).Get-fm": "handlers.(*Server).Get",
		"github.com/acme/shop/store.Find[...]":           "store.Find",
		"github.com/acme/shop/store.(*Repo[...]).Find":   "store.(*Repo).Find",
		"main.init.func1":         "main.init",
		"gopkg.in/acme%2ev3.Load": "acme.v3.Load",
	}
	for in, want := range cases {
		if got := funcName(in); got != want {
			t.Errorf("funcName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestPackagePath(t *testing.T) {
	cases := map[string]string{
		"main.main":                                   "main",
		"runtime.goexit":                              "runtime",
		"database/sql.(*DB).QueryContext.func1":       "database/sql",
		"github.com/acme/shop/handlers.(*Server).Get": "github.com/acme/shop/handlers",
		"gopkg.in/acme%2ev3.Load":                     "gopkg.in/acme.v3",
	}
	for in, want := range cases {
		if got := packagePath(in); got != want {
			t.Errorf("packagePath(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestRelativize(t *testing.T) {
	const mod = "github.com/acme/shop"
	cases := []struct{ file, pkg, mainPath, modRoot, cwd, want string }{
		// -trimpath: frame files start with the module path.
		{"github.com/acme/shop/handlers/users.go", mod + "/handlers", mod, "", "/srv", "handlers/users.go"},
		{"github.com/acme/shop/main.go", "main", mod, "", "/srv", "main.go"},
		// A main-module package locates the module root from its own import
		// path, whatever the working directory (go test runs in the package
		// directory).
		{"/ci/shop/internal/handlers/users.go", mod + "/internal/handlers", mod, "", "/ci/shop/internal/handlers", "internal/handlers/users.go"},
		{"/ci/shop/internal/handlers/users_test.go", mod + "/internal/handlers_test", mod, "", "/elsewhere", "internal/handlers/users_test.go"},
		{"/ci/shop/shop.go", mod, mod, "", "/elsewhere", "shop.go"},
		// The main package falls back to the go.mod directory, then the cwd.
		{"/ci/shop/cmd/shop/main.go", "main", mod, "/ci/shop", "/ci/shop/cmd/shop", "cmd/shop/main.go"},
		{"/ci/shop/cmd/shop/main.go", "main", "", "", "/ci/shop/cmd", "shop/main.go"},
		// A sibling directory sharing the prefix is not under cwd.
		{"/ci/shop2/users.go", "main", "", "", "/ci/shop", "/ci/shop2/users.go"},
		// Another module's file outside both stays absolute.
		{"/go/pkg/mod/github.com/acme/lib@v1.0.0/lib.go", "github.com/acme/lib", mod, "/ci/shop", "/ci/shop", "/go/pkg/mod/github.com/acme/lib@v1.0.0/lib.go"},
		{"/users.go", "main", "", "", "/", "/users.go"},
	}
	for _, c := range cases {
		if got := relativize(c.file, c.pkg, c.mainPath, c.modRoot, c.cwd); got != c.want {
			t.Errorf("relativize(%q, %q, %q, %q, %q) = %q, want %q", c.file, c.pkg, c.mainPath, c.modRoot, c.cwd, got, c.want)
		}
	}
}

func TestSkipFrame(t *testing.T) {
	r := New(Config{Driver: "database/sql", SkipPackages: []string{"github.com/acme/driver"}, SkipPrefixes: []string{"github.com/acme/orm"}})
	cases := []struct {
		fn, file string
		skip     bool
	}{
		{"runtime.goexit", "/go/src/runtime/asm.s", true},
		{"database/sql.(*DB).QueryContext", "/go/src/database/sql/sql.go", true},
		{selfPackage + ".(*conn).QueryContext", "/x/conn.go", true},
		{"github.com/acme/driver.(*Conn).QueryContext", "/x/driver.go", true},
		{"github.com/acme/orm/session.(*S).Find", "/x/find.go", true},
		{"github.com/acme/orm.Find", "/x/find.go", true},
		{"github.com/acme/orm2.Find", "/x/find.go", false},
		{"github.com/acme/shop/db.(*Queries).GetUser", "/x/db/query.sql.go", true},
		{"github.com/acme/shop/db.Load", "/x/db/models.gen.go", true},
		// The package's external test package is application code.
		{selfPackage + "_test.TestX", "/x/x_test.go", false},
		{"main.main", "/x/main.go", false},
		{"github.com/acme/shop/handlers.Get", "/x/users.go", false},
		// GORM and its drivers are skipped by default.
		{"gorm.io/gorm.(*DB).First", "/go/pkg/mod/gorm.io/gorm@v1.31.2/finisher_api.go", true},
		{"gorm.io/gorm/callbacks.Query", "/go/pkg/mod/gorm.io/gorm@v1.31.2/callbacks/query.go", true},
		{"gorm.io/driver/postgres.Dialector.Initialize", "/go/pkg/mod/gorm.io/driver/postgres@v1.6.3/postgres.go", true},
		{"gorm.io2/x.F", "/x/f.go", false},
		// The standard library is never the caller.
		{"testing.tRunner", "/go/src/testing/testing.go", true},
		{"net/http.HandlerFunc.ServeHTTP", "/go/src/net/http/server.go", true},
		{"time.goFunc", "/go/src/time/sleep.go", true},
	}
	for _, c := range cases {
		if got := r.SkipFrame(runtime.Frame{Function: c.fn, File: c.file}); got != c.skip {
			t.Errorf("SkipFrame(%s, %s) = %v, want %v", c.fn, c.file, got, c.skip)
		}
	}
}

// A main module whose path has no dot ("module shop") is not the standard
// library, nor is its external test package.
func TestDotlessMainModuleIsApplicationCode(t *testing.T) {
	r := New(Config{Driver: "database/sql"})
	r.mainPath = "shop"
	for fn, skip := range map[string]bool{
		"shop.Run":                 false,
		"shop/handlers.Get":        false,
		"shop/handlers_test.TestX": false,
		"main.main":                false,
		"testing.tRunner":          true,
		"net/http.(*conn).serve":   true,
		"shopping/cart.Add":        true, // another dotless path: treated as standard library
	} {
		if got := r.SkipFrame(runtime.Frame{Function: fn, File: "/x/x.go"}); got != skip {
			t.Errorf("SkipFrame(%s) = %v, want %v", fn, got, skip)
		}
	}
}

// Every frame of this package and of the testing package is skipped, so a
// call from here finds no application frame and tags the driver only, never a
// library or standard library path.
func TestCommentWithoutApplicationFrame(t *testing.T) {
	r := New(Config{Driver: "database/sql"})
	want := `/*db_driver='database%2Fsql'*/`
	if got := r.comment(0); got != want {
		t.Errorf("comment = %s, want %s", got, want)
	}
	if got := r.commentUncached(0); got != want {
		t.Errorf("commentUncached = %s, want %s", got, want)
	}
}

// A configured generated file is skipped only for methods on Queries, the
// shape a query generator writes; an application file of the same name is not.
func TestGeneratedFiles(t *testing.T) {
	r := New(Config{Driver: "pgx", GeneratedFiles: []string{"batch.go"}})
	for _, c := range []struct {
		fn, file string
		skip     bool
	}{
		{"github.com/acme/shop/db.(*Queries).CreateUsers", "/x/db/batch.go", true},
		{"github.com/acme/shop/db.(*CreateUsersBatchResults).Exec", "/x/db/batch.go", false},
		{"github.com/acme/shop/jobs.RunBatch", "/x/jobs/batch.go", false},
		{"github.com/acme/shop/db.(*Queries).CreateUsers", "/x/db/batches.go", false},
	} {
		if got := r.SkipFrame(runtime.Frame{Function: c.fn, File: c.file}); got != c.skip {
			t.Errorf("SkipFrame(%s, %s) = %v, want %v", c.fn, c.file, got, c.skip)
		}
	}
	if New(Config{Driver: "database/sql"}).SkipFrame(runtime.Frame{Function: "github.com/acme/shop/db.(*Queries).CreateUsers", File: "/x/db/batch.go"}) {
		t.Error("batch.go skipped without being configured")
	}
}
