package shop_test

import (
	"context"
	"strings"
	"testing"

	"github.com/acme/shop/accounts"
	"github.com/acme/shop/blog"
	"github.com/jackc/pgx/v5"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// Transactions and savepoints. Where a scenario cannot occur:
//   - database/sql and sqlx have no callback form and no savepoint API; their
//     begin/commit is in TestTagsReachPgStatStatements and
//     TestSqlxTagsNameTheApplication.
//   - ent generates no callback form, and refuses a transaction inside a
//     transaction, so it has no savepoint; its begin/commit is in
//     TestEntTagsNameTheApplication.
//   - None of these ORMs buffers writes until commit: each statement is sent
//     by the call that builds it, so there is no flush at commit to attribute.

const txFile = "tx_test.go"

func gormTransfer(ctx context.Context, db *gorm.DB) error {
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&accounts.Account{Email: "ada@acme.test", Plan: "free"}).Error; err != nil { // at:gormTxCallback
			return err
		}
		// A nested Transaction is a savepoint. GORM sends SAVEPOINT and
		// RELEASE SAVEPOINT from the call that opens it.
		return tx.Transaction(func(sp *gorm.DB) error { // at:gormSavepoint
			return sp.Model(&accounts.Account{}).Where("email = ?", "ada@acme.test").Update("plan", "pro").Error // at:gormInSavepoint
		})
	})
}

func gormBeginCommit(ctx context.Context, db *gorm.DB) error {
	tx := db.WithContext(ctx).Begin()
	if err := tx.Error; err != nil {
		return err
	}
	if err := tx.Create(&accounts.Account{Email: "grace@acme.test", Plan: "free"}).Error; err != nil { // at:gormTxBegin
		tx.Rollback()
		return err
	}
	return tx.Commit().Error
}

func TestGormTransactionsAndSavepoints(t *testing.T) {
	admin := setupDB(t,
		"DROP TABLE IF EXISTS accounts",
		"CREATE TABLE accounts (id bigserial PRIMARY KEY, email text NOT NULL UNIQUE, plan text NOT NULL)",
	)
	sqlDB, _ := openRecorded(t, 0)
	gdb, err := gorm.Open(postgres.New(postgres.Config{Conn: sqlDB}), &gorm.Config{Logger: logger.Discard})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := gormTransfer(ctx, gdb); err != nil {
		t.Fatal(err)
	}
	var plan string
	if err := admin.QueryRow("SELECT plan FROM accounts WHERE email = 'ada@acme.test'").Scan(&plan); err != nil || plan != "pro" {
		t.Fatalf("plan = %q, %v: the savepoint's update did not commit", plan, err)
	}
	// GORM releases no savepoint on success, so SAVEPOINT is its only
	// statement here.
	stmts := checkStored(t, admin, "database/sql",
		siteAt(t, txFile, "gormTxCallback", "shop_test.gormTransfer"),
		siteAt(t, txFile, "gormSavepoint", "shop_test.gormTransfer"),
		siteAt(t, txFile, "gormInSavepoint", "shop_test.gormTransfer"),
	)
	if n := len(statementsStarting(stmts, "SAVEPOINT ")); n != 1 {
		t.Errorf("stored %d SAVEPOINT statements, want 1", n)
	}

	// gormBeginCommit sends the same INSERT, which pg_stat_statements would
	// file under gormTransfer's text: reset first.
	resetStatements(t, admin)
	if err := gormBeginCommit(ctx, gdb); err != nil {
		t.Fatal(err)
	}
	checkStored(t, admin, "database/sql", siteAt(t, txFile, "gormTxBegin", "shop_test.gormBeginCommit"))
}

func bunBeginCommit(ctx context.Context, db *bun.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	a := &blog.Author{Name: "ada"}
	if _, err := tx.NewInsert().Model(a).Exec(ctx); err != nil { // at:bunTxBegin
		return err
	}
	// Tx.BeginTx opens a savepoint; rolling it back undoes the rename only.
	sp, err := tx.BeginTx(ctx, nil) // at:bunSavepoint
	if err != nil {
		return err
	}
	if _, err := sp.NewUpdate().Model(a).Set("name = ?", "grace").WherePK().Exec(ctx); err != nil { // at:bunInSavepoint
		return err
	}
	if err := sp.Rollback(); err != nil { // at:bunSavepointRollback
		return err
	}
	return tx.Commit()
}

func bunNestedRunInTx(ctx context.Context, db *bun.DB, authorID int64) error {
	return db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		// Tx.RunInTx runs its callback inside a savepoint, which it opens
		// and releases from this call.
		return tx.RunInTx(ctx, nil, func(ctx context.Context, sp bun.Tx) error { // at:bunRunInTxSavepoint
			_, err := sp.NewInsert().Model(&blog.Post{AuthorID: authorID, Title: "notes"}).Exec(ctx) // at:bunInRunInTx
			return err
		})
	})
}

func TestBunBeginCommitAndSavepoints(t *testing.T) {
	admin := setupDB(t,
		"DROP TABLE IF EXISTS posts, authors",
		"CREATE TABLE authors (id bigserial PRIMARY KEY, name text NOT NULL)",
		"CREATE TABLE posts (id bigserial PRIMARY KEY, author_id bigint NOT NULL REFERENCES authors, title text NOT NULL)",
	)
	sqlDB, _ := openRecorded(t, 0)
	db := bun.NewDB(sqlDB, pgdialect.New())
	ctx := context.Background()
	if err := bunBeginCommit(ctx, db); err != nil {
		t.Fatal(err)
	}
	var name string
	if err := admin.QueryRow("SELECT name FROM authors").Scan(&name); err != nil || name != "ada" {
		t.Fatalf("name = %q, %v: the savepoint was not rolled back, or the transaction not committed", name, err)
	}
	stmts := checkStored(t, admin, "database/sql",
		siteAt(t, txFile, "bunTxBegin", "shop_test.bunBeginCommit"),
		siteAt(t, txFile, "bunSavepoint", "shop_test.bunBeginCommit"),
		siteAt(t, txFile, "bunInSavepoint", "shop_test.bunBeginCommit"),
		siteAt(t, txFile, "bunSavepointRollback", "shop_test.bunBeginCommit"),
	)
	for _, prefix := range []string{"SAVEPOINT ", "ROLLBACK TO SAVEPOINT "} {
		if n := len(statementsStarting(stmts, prefix)); n != 1 {
			t.Errorf("stored %d %q statements, want 1", n, prefix)
		}
	}

	// pg_stat_statements stores SAVEPOINT with its name as a constant, so
	// the next one would be filed under bunBeginCommit's text: reset first.
	resetStatements(t, admin)
	var authorID int64
	if err := admin.QueryRow("SELECT id FROM authors").Scan(&authorID); err != nil {
		t.Fatal(err)
	}
	if err := bunNestedRunInTx(ctx, db, authorID); err != nil {
		t.Fatal(err)
	}
	var title string
	if err := admin.QueryRow("SELECT title FROM posts").Scan(&title); err != nil || title != "notes" {
		t.Fatalf("title = %q, %v", title, err)
	}
	stmts = checkStored(t, admin, "database/sql",
		siteAt(t, txFile, "bunRunInTxSavepoint", "shop_test.bunNestedRunInTx"),
		siteAt(t, txFile, "bunInRunInTx", "shop_test.bunNestedRunInTx"),
	)
	for _, prefix := range []string{"SAVEPOINT ", "RELEASE SAVEPOINT "} {
		if n := len(statementsStarting(stmts, prefix)); n != 1 {
			t.Errorf("stored %d %q statements, want 1", n, prefix)
		}
	}
}

func pgxRestock(ctx context.Context, db interface {
	Begin(context.Context) (pgx.Tx, error)
}) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "UPDATE products SET stock = stock + 1 WHERE name = $1", "pen"); err != nil { // at:pgxTxCallback
			return err
		}
		// BeginFunc on a transaction opens a savepoint, which pgx sends
		// itself; the statement inside it is the application's.
		return pgx.BeginFunc(ctx, tx, func(sp pgx.Tx) error {
			_, err := sp.Exec(ctx, "UPDATE products SET stock = 10 WHERE name = $1", "ink") // at:pgxInSavepoint
			return err
		})
	})
}

func TestPgxBeginFuncAndSavepoint(t *testing.T) {
	admin := setupDB(t,
		"DROP TABLE IF EXISTS products",
		"CREATE TABLE products (id bigserial PRIMARY KEY, name text NOT NULL UNIQUE, stock int NOT NULL DEFAULT 0)",
		"INSERT INTO products (name) VALUES ('pen'), ('ink')",
	)
	db, _, _ := openPgx(t, 0)
	if err := pgxRestock(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	var pen, ink int
	if err := admin.QueryRow("SELECT (SELECT stock FROM products WHERE name = 'pen'), (SELECT stock FROM products WHERE name = 'ink')").Scan(&pen, &ink); err != nil || pen != 1 || ink != 10 {
		t.Fatalf("stock = %d, %d, %v", pen, ink, err)
	}
	checkStored(t, admin, "pgx",
		siteAt(t, txFile, "pgxTxCallback", "shop_test.pgxRestock"),
		siteAt(t, txFile, "pgxInSavepoint", "shop_test.pgxRestock"),
	)
}

// statementsStarting returns the statements starting with prefix.
func statementsStarting(stmts []string, prefix string) []string {
	var out []string
	for _, q := range stmts {
		if strings.HasPrefix(q, prefix) {
			out = append(out, q)
		}
	}
	return out
}
