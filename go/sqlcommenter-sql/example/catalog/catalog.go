// Package catalog is a small application using pgx directly, whose
// statements the integration test reads back from pg_stat_statements. Each
// statement's line carries an "at:" marker the test looks up.
package catalog

import (
	"context"

	"github.com/acme/shop/pgxstore"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/pgxcommenter"
)

type Catalog struct {
	DB *pgxcommenter.DB
}

// ShowProduct goes through generated query code; the tag must name
// ShowProduct.
func (c *Catalog) ShowProduct(ctx context.Context, id int64) (pgxstore.Product, error) {
	return pgxstore.New(c.DB).GetProduct(ctx, id) // at:ShowProduct
}

// ListProducts sends a statement ending in ';'.
func (c *Catalog) ListProducts(ctx context.Context) ([]string, error) {
	rows, err := c.DB.Query(ctx, "SELECT name FROM products ORDER BY id LIMIT $1;", 10) // at:ListProducts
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

// Restock runs generated query code in a transaction through WithTx.
func (c *Catalog) Restock(ctx context.Context, id int64, n int32) error {
	tx, err := c.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err := pgxstore.New(c.DB).WithTx(tx).AddStock(ctx, pgxstore.AddStockParams{Stock: n, ID: id}); err != nil { // at:Restock
		return err
	}
	return tx.Commit(ctx)
}
