package shop_test

import (
	"strings"
	"testing"
	"time"

	"github.com/alexedwards/scs/postgresstore"
)

// A library that sends its own SQL: a session store. Its frames are not the
// application, though they sit outside the standard library and every
// skipped package: Commit names the application line that called it, and
// the cleanup the store runs on a goroutine of its own, with no application
// frame at all, carries no file and no func_name, never a path inside the
// library.

func saveSession(store *postgresstore.PostgresStore) error {
	return store.Commit("token-1", []byte("cart"), time.Now().Add(time.Hour)) // at:saveSession
}

func TestLibraryFramesAreNotTheCaller(t *testing.T) {
	admin := setupDB(t,
		"DROP TABLE IF EXISTS sessions",
		"CREATE TABLE sessions (token text PRIMARY KEY, data bytea NOT NULL, expiry timestamptz NOT NULL)",
	)
	db, rec := openRecorded(t, 0)
	store := postgresstore.NewWithCleanupInterval(db, 10*time.Millisecond)
	if err := saveSession(store); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for len(rec.peek("DELETE FROM sessions WHERE expiry")) == 0 {
		if time.Now().After(deadline) {
			t.Fatal("the store's cleanup never ran")
		}
		time.Sleep(10 * time.Millisecond)
	}
	store.StopCleanup()

	stored := storedTagged(t, admin)
	var commit, cleanup []string
	for _, q := range stored {
		t.Logf("stored: %s", q)
		switch {
		case strings.HasPrefix(q, "INSERT INTO sessions"):
			commit = append(commit, q)
		case strings.HasPrefix(q, "DELETE FROM sessions"):
			cleanup = append(cleanup, q)
		default:
			t.Errorf("unexpected statement %s", q)
		}
	}
	if len(commit) != 1 || len(cleanup) != 1 {
		t.Fatalf("stored %q, want one commit and one cleanup", stored)
	}
	expectSite(t, commit[0], "database/sql", siteAt(t, "library_test.go", "saveSession", "shop_test.saveSession"), "", "")
	if want := "DELETE FROM sessions WHERE expiry < current_timestamp/*db_driver='database%2Fsql'*/"; cleanup[0] != want {
		t.Errorf("cleanup stored as %q, want %q", cleanup[0], want)
	}
}
