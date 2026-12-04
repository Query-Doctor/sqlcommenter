// Package inventory is application code using sqlx, for the integration test
// that checks sqlx's frames are skipped. Each statement's line carries an
// "at:" marker the test looks up.
package inventory

import (
	"context"

	"github.com/jmoiron/sqlx"
)

type Item struct {
	SKU string `db:"sku"`
	Qty int    `db:"qty"`
}

type Store struct {
	DB *sqlx.DB
}

func (s *Store) AddItem(ctx context.Context, it Item) error {
	_, err := s.DB.NamedExecContext(ctx, "INSERT INTO items (sku, qty) VALUES (:sku, :qty)", it) // at:AddItem
	return err
}

func (s *Store) GetItem(ctx context.Context, sku string) (Item, error) {
	var it Item
	err := s.DB.GetContext(ctx, &it, "SELECT sku, qty FROM items WHERE sku = $1", sku) // at:GetItem
	return it, err
}
