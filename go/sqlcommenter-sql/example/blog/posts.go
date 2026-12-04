package blog

import (
	"context"

	"github.com/uptrace/bun"
)

type Post struct {
	bun.BaseModel `bun:"table:posts"`

	ID       int64  `bun:"id,pk,autoincrement"`
	AuthorID int64  `bun:"author_id,notnull"`
	Title    string `bun:"title,notnull"`
}

// Publish inserts posts inside bun's RunInTx, so the statement is sent from
// a closure.
func Publish(ctx context.Context, db *bun.DB, authorID int64, titles ...string) error {
	return db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		posts := make([]Post, len(titles))
		for i, title := range titles {
			posts[i] = Post{AuthorID: authorID, Title: title}
		}
		_, err := tx.NewInsert().Model(&posts).Exec(ctx) // at:Publish
		return err
	})
}

// RecentTitles sets bun's own comment, which bun writes before the statement.
func RecentTitles(ctx context.Context, db bun.IDB) ([]string, error) {
	var titles []string
	err := db.NewSelect().Model((*Post)(nil)).Column("title").Order("id DESC").Limit(10).Comment("recent titles").Scan(ctx, &titles) // at:RecentTitles
	return titles, err
}

// PostCount sends raw SQL ending in ';'.
func PostCount(ctx context.Context, db bun.IDB) (int, error) {
	var n int
	err := db.NewRaw("SELECT count(*) FROM posts;").Scan(ctx, &n) // at:PostCount
	return n, err
}
