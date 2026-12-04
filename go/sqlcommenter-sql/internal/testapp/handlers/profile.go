package handlers

import (
	"context"
	"database/sql"
)

func loadProfile(ctx context.Context, db *sql.DB) error {
	rows, err := db.QueryContext(ctx, "SELECT bio FROM profiles") // at:loadProfile
	if err != nil {
		return err
	}
	return rows.Close()
}
