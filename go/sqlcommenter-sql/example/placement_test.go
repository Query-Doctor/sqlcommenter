package shop_test

import (
	"context"
	"database/sql"
	"strings"
	"testing"

	"github.com/jmoiron/sqlx"
	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/pgxcommenter"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// Placement, read back from pg_stat_statements: a statement ending in ';'
// gets the comment before the ';' (after it, Postgres would drop it), and a
// statement already ending in a comment is sent unchanged. ent writes every
// statement itself and offers no raw statement, so neither case reaches it.

const placeFile = "placement_test.go"

// ownComment is a statement already ending in a comment, as the
// application wrote it, and as pg_stat_statements stores it.
const (
	ownComment       = "SELECT name FROM widgets WHERE id = $1 /* nightly report */;"
	ownCommentStored = "SELECT name FROM widgets WHERE id = $1 /* nightly report */"
)

func sqlSemicolon(ctx context.Context, db *sql.DB) error {
	var id int64
	return db.QueryRowContext(ctx, "SELECT id FROM widgets WHERE id = $1;", 1).Scan(&id) // at:sqlSemicolon
}

func sqlOwnComment(ctx context.Context, db *sql.DB) error {
	var name string
	return db.QueryRowContext(ctx, ownComment, 1).Scan(&name)
}

func pgxSemicolon(ctx context.Context, db *pgxcommenter.DB) error {
	var id int64
	return db.QueryRow(ctx, "SELECT id FROM widgets WHERE id = $1;", 1).Scan(&id) // at:pgxSemicolon
}

func pgxOwnComment(ctx context.Context, db *pgxcommenter.DB) error {
	var name string
	return db.QueryRow(ctx, ownComment, 1).Scan(&name)
}

func gormSemicolon(ctx context.Context, db *gorm.DB) error {
	var ids []int64
	return db.WithContext(ctx).Raw("SELECT id FROM widgets WHERE id = $1;", 1).Scan(&ids).Error // at:gormSemicolon
}

func gormOwnComment(ctx context.Context, db *gorm.DB) error {
	var names []string
	return db.WithContext(ctx).Raw(ownComment, 1).Scan(&names).Error
}

func sqlxSemicolon(ctx context.Context, db *sqlx.DB) error {
	var ids []int64
	return db.SelectContext(ctx, &ids, "SELECT id FROM widgets WHERE id = $1;", 1) // at:sqlxSemicolon
}

func sqlxOwnComment(ctx context.Context, db *sqlx.DB) error {
	var names []string
	return db.SelectContext(ctx, &names, ownComment, 1)
}

func bunSemicolon(ctx context.Context, db *bun.DB) error {
	var ids []int64
	return db.NewRaw("SELECT id FROM widgets WHERE id = ?;", 1).Scan(ctx, &ids) // at:bunSemicolon
}

// bun writes the argument into the text, which pg_stat_statements turns
// back into $1.
func bunOwnComment(ctx context.Context, db *bun.DB) error {
	var names []string
	return db.NewRaw("SELECT name FROM widgets WHERE id = ? /* nightly report */;", 1).Scan(ctx, &names)
}

func TestCommentPlacement(t *testing.T) {
	ctx := context.Background()
	cases := []struct {
		name, driver, marker, fn string
		// open returns the call ending in ';', the call ending in a
		// comment, and what that second call must send unchanged.
		open func(t *testing.T) (semicolon, own func() error, ownSent string, rec *sentRecorder)
	}{
		{"database/sql", "database/sql", "sqlSemicolon", "shop_test.sqlSemicolon", func(t *testing.T) (func() error, func() error, string, *sentRecorder) {
			db, rec := openRecorded(t, 0)
			return func() error { return sqlSemicolon(ctx, db) }, func() error { return sqlOwnComment(ctx, db) }, ownComment, rec
		}},
		{"pgx", "pgx", "pgxSemicolon", "shop_test.pgxSemicolon", func(t *testing.T) (func() error, func() error, string, *sentRecorder) {
			db, _, rec := openPgx(t, 0)
			return func() error { return pgxSemicolon(ctx, db) }, func() error { return pgxOwnComment(ctx, db) }, ownComment, rec
		}},
		{"GORM", "database/sql", "gormSemicolon", "shop_test.gormSemicolon", func(t *testing.T) (func() error, func() error, string, *sentRecorder) {
			db, rec := openRecorded(t, 0)
			gdb, err := gorm.Open(postgres.New(postgres.Config{Conn: db}), &gorm.Config{Logger: logger.Discard})
			if err != nil {
				t.Fatal(err)
			}
			return func() error { return gormSemicolon(ctx, gdb) }, func() error { return gormOwnComment(ctx, gdb) }, ownComment, rec
		}},
		{"sqlx", "database/sql", "sqlxSemicolon", "shop_test.sqlxSemicolon", func(t *testing.T) (func() error, func() error, string, *sentRecorder) {
			db, rec := openRecorded(t, 0)
			xdb := sqlx.NewDb(db, "pgx")
			return func() error { return sqlxSemicolon(ctx, xdb) }, func() error { return sqlxOwnComment(ctx, xdb) }, ownComment, rec
		}},
		{"bun", "database/sql", "bunSemicolon", "shop_test.bunSemicolon", func(t *testing.T) (func() error, func() error, string, *sentRecorder) {
			db, rec := openRecorded(t, 0)
			bdb := bun.NewDB(db, pgdialect.New())
			return func() error { return bunSemicolon(ctx, bdb) }, func() error { return bunOwnComment(ctx, bdb) },
				"SELECT name FROM widgets WHERE id = 1 /* nightly report */;", rec
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			admin := setupDB(t,
				"DROP TABLE IF EXISTS widgets",
				"CREATE TABLE widgets (id bigint PRIMARY KEY, name text NOT NULL)",
				"INSERT INTO widgets VALUES (1, 'bolt')",
			)
			semicolon, own, ownSent, rec := c.open(t)
			if err := semicolon(); err != nil {
				t.Fatal(err)
			}
			if err := own(); err != nil {
				t.Fatal(err)
			}
			sentOwn := rec.take("nightly report")
			if len(sentOwn) != 1 || sentOwn[0].sql != ownSent {
				t.Errorf("sent %q, want %q unchanged", sentOwn, ownSent)
			}

			// The ';' statement is stored with our comment, which went
			// before the ';'.
			stmts := checkStored(t, admin, c.driver, siteAt(t, placeFile, c.marker, c.fn))
			if len(stmts) != 1 || !strings.HasPrefix(stmts[0], "SELECT id FROM widgets WHERE id = $1/*") {
				t.Errorf("stored %q", stmts)
			}
			// The statement ending in a comment is stored as written.
			var n int
			if err := admin.QueryRow(`SELECT count(*) FROM pg_stat_statements s
				JOIN pg_database d ON d.oid = s.dbid
				WHERE d.datname = current_database() AND query = $1`, ownCommentStored).Scan(&n); err != nil || n != 1 {
				t.Errorf("pg_stat_statements holds %d entries reading %q, want 1 (%v)", n, ownCommentStored, err)
			}
		})
	}
}
