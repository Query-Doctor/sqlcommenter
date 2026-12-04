// Package web serves the same two order pages from each supported router.
// Both pages read the order through one call site, so a statement from that
// call site carries the route of whichever page sent it.
package web

import (
	"context"
	"database/sql"

	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/pgxcommenter"
)

// Store reads an order's total.
type Store interface {
	OrderTotal(ctx context.Context, id int64) (int, error)
}

// SQLStore reads through the database/sql wrapper.
type SQLStore struct{ DB *sql.DB }

func (s SQLStore) OrderTotal(ctx context.Context, id int64) (int, error) {
	var total int
	err := s.DB.QueryRowContext(ctx, "SELECT total FROM route_orders WHERE id = $1", id).Scan(&total) // at:SQLStore
	return total, err
}

// PgxStore reads through the pgx wrapper.
type PgxStore struct{ DB *pgxcommenter.DB }

func (s PgxStore) OrderTotal(ctx context.Context, id int64) (int, error) {
	var total int
	err := s.DB.QueryRow(ctx, "SELECT total FROM route_orders WHERE id = $1 AND total >= 0", id).Scan(&total) // at:PgxStore
	return total, err
}
