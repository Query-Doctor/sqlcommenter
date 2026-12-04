package catalog

import (
	"context"
	"errors"

	"github.com/acme/shop/pgxstore"
	"github.com/jackc/pgx/v5"
)

// Import adds products through generated batch code, then looks each one up
// in a helper.
func (c *Catalog) Import(ctx context.Context, names ...string) ([]int64, error) {
	params := make([]pgxstore.CreateProductsParams, len(names))
	for i, n := range names {
		params[i] = pgxstore.CreateProductsParams{Name: n}
	}
	var err error
	pgxstore.New(c.DB).CreateProducts(ctx, params).Exec(func(_ int, e error) { // at:Import
		err = errors.Join(err, e)
	})
	if err != nil {
		return nil, err
	}
	ids := make([]int64, len(names))
	for i, n := range names {
		if ids[i], err = findByName(ctx, c, n); err != nil {
			return nil, err
		}
	}
	return ids, nil
}

// findByName uses named arguments.
func findByName(ctx context.Context, c *Catalog, name string) (int64, error) {
	var id int64
	err := c.DB.QueryRow(ctx, "SELECT id FROM products WHERE name = @name", pgx.NamedArgs{"name": name}).Scan(&id) // at:findByName
	return id, err
}
