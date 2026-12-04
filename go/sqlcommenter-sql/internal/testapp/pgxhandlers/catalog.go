// Package pgxhandlers is application code calling Postgres through pgx and
// generated query code, for the tests that check which frame a statement is
// attributed to. Each statement's line carries an "at:" marker the tests
// look up.
package pgxhandlers

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/testapp/pgxdb"
)

// DB is what the handlers need: generated query code's DBTX, plus Begin. A
// *pgxcommenter.DB has both, and so does an untagged pool.
type DB interface {
	pgxdb.DBTX
	Begin(context.Context) (pgx.Tx, error)
}

type Catalog struct {
	DB DB
}

// ShowProduct goes through generated query code; the tag must name
// ShowProduct.
func (c *Catalog) ShowProduct(ctx context.Context, id int64) error {
	_, err := pgxdb.New(c.DB).GetProduct(ctx, id) // at:ShowProduct
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	return err
}

// Restock runs generated query code inside a transaction from the wrapper,
// the way generated code's WithTx is meant to be used.
func (c *Catalog) Restock(ctx context.Context, id int64, n int32) error {
	tx, err := c.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err := pgxdb.New(c.DB).WithTx(tx).AddStock(ctx, pgxdb.AddStockParams{Stock: n, ID: id}); err != nil { // at:Restock
		return err
	}
	return tx.Commit(ctx)
}

// Import queues a batch through generated batch code.
func (c *Catalog) Import(ctx context.Context, names ...string) error {
	params := make([]pgxdb.CreateProductsParams, len(names))
	for i, n := range names {
		params[i] = pgxdb.CreateProductsParams{Name: n}
	}
	var err error
	pgxdb.New(c.DB).CreateProducts(ctx, params).Exec(func(_ int, e error) { // at:Import
		err = errors.Join(err, e)
	})
	return err
}
