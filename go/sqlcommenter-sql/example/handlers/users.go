// Package handlers is a small application whose statements the integration
// test reads back from pg_stat_statements. Each statement's line carries an
// "at:" marker the test looks up.
package handlers

import (
	"context"
	"database/sql"
	"sync"

	"github.com/acme/shop/store"
)

type Server struct {
	DB *sql.DB
}

// ShowUser goes through generated query code; the tag must name ShowUser.
func (s *Server) ShowUser(ctx context.Context, id int64) (store.User, error) {
	return store.New(s.DB).GetUser(ctx, id) // at:ShowUser
}

// ListUsers sends a statement ending in ';'.
func (s *Server) ListUsers(ctx context.Context) ([]string, error) {
	rows, err := s.DB.QueryContext(ctx, "SELECT name FROM users ORDER BY id LIMIT $1;", 10) // at:ListUsers
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var names []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			return nil, err
		}
		names = append(names, n)
	}
	return names, rows.Err()
}

// RefreshCounts issues its statement from a goroutine.
func (s *Server) RefreshCounts(ctx context.Context) error {
	var wg sync.WaitGroup
	var err error
	wg.Add(1)
	go func() {
		defer wg.Done()
		_, err = s.DB.ExecContext(ctx, "UPDATE users SET order_count = (SELECT count(*) FROM orders WHERE orders.user_id = users.id)") // at:RefreshCounts
	}()
	wg.Wait()
	return err
}
