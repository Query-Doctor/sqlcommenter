package handlers

import (
	"context"
	"database/sql"
	"os"
	"strconv"
	"strings"
	"testing"

	sqlcommenter "github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/fakedriver"
)

// go test runs this package with its own directory as the working directory;
// file must still be relative to the module root, as it is from the root
// package's tests and under -trimpath.
func TestFileIsModuleRelativeFromPackageDirectory(t *testing.T) {
	rec := &fakedriver.Recorder{}
	db := sql.OpenDB(sqlcommenter.WrapConnector(&fakedriver.Connector{Rec: rec}))
	defer db.Close()
	if err := (&Server{DB: db}).ShowProfile(context.Background()); err != nil {
		t.Fatal(err)
	}
	src, err := os.ReadFile("profile.go")
	if err != nil {
		t.Fatal(err)
	}
	line := 0
	for i, l := range strings.Split(string(src), "\n") {
		if strings.HasSuffix(l, "// at:loadProfile") {
			line = i + 1
		}
	}
	want := "file='internal%2Ftestapp%2Fhandlers%2Fprofile.go%3A" + strconv.Itoa(line) + "'"
	if got := rec.Take()[0]; !strings.Contains(got, want) {
		t.Errorf("got %q, want it to contain %s", got, want)
	}
}
