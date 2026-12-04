package shop_test

import (
	"context"
	"testing"

	"github.com/acme/shop/inventory"
	"github.com/jmoiron/sqlx"
)

// TestSqlxTagsNameTheApplication runs a named insert, a Get, a transaction
// whose update comes from a helper, and a Select ending in ';', and checks
// every statement names the inventory function that sent it, never a sqlx
// frame.
func TestSqlxTagsNameTheApplication(t *testing.T) {
	sqlDB, admin := openTagged(t,
		"DROP TABLE IF EXISTS stock_moves, items",
		"CREATE TABLE items (sku text PRIMARY KEY, qty int NOT NULL)",
		"CREATE TABLE stock_moves (id bigserial PRIMARY KEY, sku text NOT NULL REFERENCES items, delta int NOT NULL)",
	)
	// "pgx" makes sqlx rebind its named and ? queries to $1 placeholders.
	s := &inventory.Store{DB: sqlx.NewDb(sqlDB, "pgx")}
	ctx := context.Background()

	if err := s.AddItem(ctx, inventory.Item{SKU: "bolt", Qty: 10}); err != nil {
		t.Fatal(err)
	}
	if it, err := s.GetItem(ctx, "bolt"); err != nil || it.Qty != 10 {
		t.Fatalf("GetItem = %+v, %v", it, err)
	}
	if err := s.Move(ctx, "bolt", -8); err != nil {
		t.Fatal(err)
	}
	if items, err := s.LowStock(ctx, 5); err != nil || len(items) != 1 {
		t.Fatalf("LowStock = %+v, %v", items, err)
	}

	checkTags(t, admin, map[string]string{
		"inventory.(*Store).AddItem":  at(t, "inventory/items.go", "AddItem"),
		"inventory.(*Store).GetItem":  at(t, "inventory/items.go", "GetItem"),
		"inventory.(*Store).Move":     at(t, "inventory/stock.go", "Move"),
		"inventory.adjust":            at(t, "inventory/stock.go", "adjust"),
		"inventory.(*Store).LowStock": at(t, "inventory/stock.go", "LowStock"),
	})
}
