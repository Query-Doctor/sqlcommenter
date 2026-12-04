package handlers

import (
	"context"
	"database/sql"
)

// PlaceOrder writes inside a transaction through a helper.
func (s *Server) PlaceOrder(ctx context.Context, userID int64, total int) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := insertOrder(ctx, tx, userID, total); err != nil {
		return err
	}
	return tx.Commit()
}

func insertOrder(ctx context.Context, tx *sql.Tx, userID int64, total int) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO orders (user_id, total) VALUES ($1, $2)", userID, total) // at:insertOrder
	return err
}

// PruneOrders prepares a statement once and runs it.
func (s *Server) PruneOrders(ctx context.Context, below int) error {
	stmt, err := s.DB.PrepareContext(ctx, "DELETE FROM orders WHERE total < $1") // at:PruneOrders
	if err != nil {
		return err
	}
	defer stmt.Close()
	_, err = stmt.ExecContext(ctx, below)
	return err
}
