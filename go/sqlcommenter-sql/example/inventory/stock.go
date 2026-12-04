package inventory

import (
	"context"

	"github.com/jmoiron/sqlx"
)

// Move changes an item's quantity and records the move in one transaction.
// The update is sent from the adjust helper.
func (s *Store) Move(ctx context.Context, sku string, delta int) error {
	tx, err := s.DB.BeginTxx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := adjust(ctx, tx, sku, delta); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO stock_moves (sku, delta) VALUES ($1, $2)", sku, delta); err != nil { // at:Move
		return err
	}
	return tx.Commit()
}

func adjust(ctx context.Context, tx *sqlx.Tx, sku string, delta int) error {
	_, err := tx.ExecContext(ctx, "UPDATE items SET qty = qty + $1 WHERE sku = $2", delta, sku) // at:adjust
	return err
}

// LowStock sends a statement ending in ';'.
func (s *Store) LowStock(ctx context.Context, below int) ([]Item, error) {
	var items []Item
	err := s.DB.SelectContext(ctx, &items, "SELECT sku, qty FROM items WHERE qty < $1 ORDER BY sku;", below) // at:LowStock
	return items, err
}
