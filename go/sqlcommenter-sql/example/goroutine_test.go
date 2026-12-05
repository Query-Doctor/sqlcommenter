package shop_test

import (
	"context"
	"sync"
	"testing"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/acme/shop/accounts"
	"github.com/acme/shop/billing"
	"github.com/acme/shop/blog"
	"github.com/acme/shop/ent"
	"github.com/jmoiron/sqlx"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/pgxcommenter"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// A statement sent from a goroutine the application started. The stack under
// it holds the closure, then sync.WaitGroup.Go and the runtime: the function
// that started the goroutine is not on it. The tag names the closure's line
// and, as SPEC.md asks of a closure, the function holding it. Go has no
// await; a goroutine is its other-thread case. database/sql's own case is
// handlers.(*Server).RefreshCounts in TestTagsReachPgStatStatements.

const goFile = "goroutine_test.go"

func pgxCountAsync(ctx context.Context, db *pgxcommenter.DB) (n int, err error) {
	var wg sync.WaitGroup
	wg.Go(func() {
		err = db.QueryRow(ctx, "SELECT count(*) FROM products").Scan(&n) // at:pgxGoroutine
	})
	wg.Wait()
	return n, err
}

func gormCountAsync(ctx context.Context, db *gorm.DB) (n int64, err error) {
	var wg sync.WaitGroup
	wg.Go(func() {
		err = db.WithContext(ctx).Model(&accounts.Account{}).Count(&n).Error // at:gormGoroutine
	})
	wg.Wait()
	return n, err
}

func sqlxCountAsync(ctx context.Context, db *sqlx.DB) (n int, err error) {
	var wg sync.WaitGroup
	wg.Go(func() {
		err = db.GetContext(ctx, &n, "SELECT count(*) FROM items") // at:sqlxGoroutine
	})
	wg.Wait()
	return n, err
}

func bunCountAsync(ctx context.Context, db *bun.DB) (n int64, err error) {
	var wg sync.WaitGroup
	wg.Go(func() {
		n, err = db.NewSelect().Model((*blog.Author)(nil)).Count(ctx) // at:bunGoroutine
	})
	wg.Wait()
	return n, err
}

func entCountAsync(ctx context.Context, client *ent.Client) (n int, err error) {
	var wg sync.WaitGroup
	wg.Go(func() {
		n, err = client.Customer.Query().Count(ctx) // at:entGoroutine
	})
	wg.Wait()
	return n, err
}

func TestStatementFromAGoroutine(t *testing.T) {
	ctx := context.Background()

	t.Run("pgx", func(t *testing.T) {
		admin := setupDB(t,
			"DROP TABLE IF EXISTS products",
			"CREATE TABLE products (id bigserial PRIMARY KEY, name text NOT NULL UNIQUE, stock int NOT NULL DEFAULT 0)",
		)
		db, _, _ := openPgx(t, 0)
		if _, err := pgxCountAsync(ctx, db); err != nil {
			t.Fatal(err)
		}
		checkStored(t, admin, "pgx", siteAt(t, goFile, "pgxGoroutine", "shop_test.pgxCountAsync"))
	})

	t.Run("GORM", func(t *testing.T) {
		admin := setupDB(t,
			"DROP TABLE IF EXISTS accounts",
			"CREATE TABLE accounts (id bigserial PRIMARY KEY, email text NOT NULL UNIQUE, plan text NOT NULL)",
		)
		sqlDB, _ := openRecorded(t, 0)
		gdb, err := gorm.Open(postgres.New(postgres.Config{Conn: sqlDB}), &gorm.Config{Logger: logger.Discard})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := gormCountAsync(ctx, gdb); err != nil {
			t.Fatal(err)
		}
		checkStored(t, admin, "database/sql", siteAt(t, goFile, "gormGoroutine", "shop_test.gormCountAsync"))
	})

	t.Run("sqlx", func(t *testing.T) {
		admin := setupDB(t,
			"DROP TABLE IF EXISTS stock_moves, items",
			"CREATE TABLE items (sku text PRIMARY KEY, qty int NOT NULL)",
		)
		sqlDB, _ := openRecorded(t, 0)
		if _, err := sqlxCountAsync(ctx, sqlx.NewDb(sqlDB, "pgx")); err != nil {
			t.Fatal(err)
		}
		checkStored(t, admin, "database/sql", siteAt(t, goFile, "sqlxGoroutine", "shop_test.sqlxCountAsync"))
	})

	t.Run("bun", func(t *testing.T) {
		admin := setupDB(t,
			"DROP TABLE IF EXISTS posts, authors",
			"CREATE TABLE authors (id bigserial PRIMARY KEY, name text NOT NULL)",
		)
		sqlDB, _ := openRecorded(t, 0)
		if _, err := bunCountAsync(ctx, bun.NewDB(sqlDB, pgdialect.New())); err != nil {
			t.Fatal(err)
		}
		checkStored(t, admin, "database/sql", siteAt(t, goFile, "bunGoroutine", "shop_test.bunCountAsync"))
	})

	t.Run("ent", func(t *testing.T) {
		admin := setupDB(t, "DROP TABLE IF EXISTS invoices, customers")
		sqlDB, _ := openRecorded(t, 0)
		client := ent.NewClient(ent.Driver(entsql.OpenDB(dialect.Postgres, sqlDB)))
		if err := billing.Migrate(ctx, client); err != nil {
			t.Fatal(err)
		}
		resetStatements(t, admin)
		if _, err := entCountAsync(ctx, client); err != nil {
			t.Fatal(err)
		}
		checkStored(t, admin, "database/sql", siteAt(t, goFile, "entGoroutine", "shop_test.entCountAsync"))
	})
}
