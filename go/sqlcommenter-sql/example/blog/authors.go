// Package blog is application code using bun, for the integration test that
// checks bun's frames are skipped. Each statement's line carries an "at:"
// marker the test looks up.
package blog

import (
	"context"

	"github.com/uptrace/bun"
)

type Author struct {
	bun.BaseModel `bun:"table:authors"`

	ID    int64   `bun:"id,pk,autoincrement"`
	Name  string  `bun:"name,notnull"`
	Posts []*Post `bun:"rel:has-many,join:id=author_id"`
}

func AddAuthor(ctx context.Context, db bun.IDB, name string) (*Author, error) {
	a := &Author{Name: name}
	_, err := db.NewInsert().Model(a).Exec(ctx) // at:AddAuthor
	return a, err
}

func FindAuthor(ctx context.Context, db bun.IDB, id int64) (*Author, error) {
	a := new(Author)
	err := db.NewSelect().Model(a).Where("id = ?", id).Scan(ctx) // at:FindAuthor
	return a, err
}

// AuthorsWithPosts loads the posts relation: bun sends a second statement
// for the posts from inside its own code.
func AuthorsWithPosts(ctx context.Context, db bun.IDB) ([]Author, error) {
	var authors []Author
	err := db.NewSelect().Model(&authors).Relation("Posts").Order("author.id").Scan(ctx) // at:AuthorsWithPosts
	return authors, err
}

// AuthorNames sets bun's comment through the context.
func AuthorNames(ctx context.Context, db bun.IDB) ([]string, error) {
	var names []string
	err := db.NewSelect().Model((*Author)(nil)).Column("name").Order("name").Scan(bun.WithComment(ctx, "author names"), &names) // at:AuthorNames
	return names, err
}
