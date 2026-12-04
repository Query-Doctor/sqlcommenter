// Package handlers is application code calling the database, for the tests
// that check which frame a statement is attributed to. Each statement's line
// carries an "at:" marker the tests look up.
package handlers

import (
	"context"
	"database/sql"
	"errors"
	"sync"

	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/testapp/db"
)

type Server struct {
	DB *sql.DB
}

// ShowUser goes through generated query code; the tag must name ShowUser.
func (s *Server) ShowUser(ctx context.Context, id int64) error {
	_, err := db.New(s.DB).GetUser(ctx, id) // at:ShowUser
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	return err
}

// ShowProfile reaches the database through a helper in another file.
func (s *Server) ShowProfile(ctx context.Context) error {
	return loadProfile(ctx, s.DB)
}

// Refresh issues a statement from a goroutine started in a closure.
func (s *Server) Refresh(ctx context.Context) error {
	var wg sync.WaitGroup
	var err error
	wg.Add(1)
	go func() {
		defer wg.Done()
		_, err = s.DB.ExecContext(ctx, "REFRESH MATERIALIZED VIEW user_stats;") // at:Refresh
	}()
	wg.Wait()
	return err
}

// Touch calls small functions the compiler inlines: one in generated code,
// which must be skipped, and countUsers, which must be named.
func (s *Server) Touch(ctx context.Context, id int64) error {
	if err := db.New(s.DB).TouchUser(ctx, id); err != nil { // at:Touch
		return err
	}
	return countUsers(ctx, s.DB)
}

func countUsers(ctx context.Context, d *sql.DB) error {
	_, err := d.ExecContext(ctx, "SELECT count(*) FROM users") // at:countUsers
	return err
}
