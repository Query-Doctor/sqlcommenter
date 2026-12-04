package shop_test

import (
	"context"
	"strings"
	"testing"

	"github.com/acme/shop/blog"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
)

// TestBunTagsNameTheApplication runs an insert, a query, an insert inside
// RunInTx, a has-many relation load, queries carrying bun's own comment and a
// raw statement ending in ';', and checks every statement names the blog
// function that sent it, never a bun frame. pg_stat_statements records the
// raw statement without its ';', so its tag being there shows the comment
// went before the ';'.
func TestBunTagsNameTheApplication(t *testing.T) {
	sqlDB, admin := openTagged(t,
		"DROP TABLE IF EXISTS posts, authors",
		"CREATE TABLE authors (id bigserial PRIMARY KEY, name text NOT NULL)",
		"CREATE TABLE posts (id bigserial PRIMARY KEY, author_id bigint NOT NULL REFERENCES authors, title text NOT NULL)",
	)
	db := bun.NewDB(sqlDB, pgdialect.New())
	ctx := context.Background()

	a, err := blog.AddAuthor(ctx, db, "ada")
	if err != nil {
		t.Fatal(err)
	}
	if got, err := blog.FindAuthor(ctx, db, a.ID); err != nil || got.Name != "ada" {
		t.Fatalf("FindAuthor = %+v, %v", got, err)
	}
	if err := blog.Publish(ctx, db, a.ID, "notes", "engines"); err != nil {
		t.Fatal(err)
	}
	authors, err := blog.AuthorsWithPosts(ctx, db)
	if err != nil || len(authors) != 1 || len(authors[0].Posts) != 2 {
		t.Fatalf("AuthorsWithPosts = %+v, %v", authors, err)
	}
	if titles, err := blog.RecentTitles(ctx, db); err != nil || len(titles) != 2 {
		t.Fatalf("RecentTitles = %v, %v", titles, err)
	}
	if names, err := blog.AuthorNames(ctx, db); err != nil || len(names) != 1 {
		t.Fatalf("AuthorNames = %v, %v", names, err)
	}
	if n, err := blog.PostCount(ctx, db); err != nil || n != 2 {
		t.Fatalf("PostCount = %d, %v", n, err)
	}

	stmts := checkTags(t, admin, map[string]string{
		"blog.AddAuthor":        at(t, "blog/authors.go", "AddAuthor"),
		"blog.FindAuthor":       at(t, "blog/authors.go", "FindAuthor"),
		"blog.AuthorsWithPosts": at(t, "blog/authors.go", "AuthorsWithPosts"),
		"blog.AuthorNames":      at(t, "blog/authors.go", "AuthorNames"),
		"blog.Publish":          at(t, "blog/posts.go", "Publish"),
		"blog.RecentTitles":     at(t, "blog/posts.go", "RecentTitles"),
		"blog.PostCount":        at(t, "blog/posts.go", "PostCount"),
	})
	if n := len(statementsLike(stmts, "func_name='blog.AuthorsWithPosts'")); n != 2 {
		t.Errorf("AuthorsWithPosts recorded %d statements, want 2", n)
	}
	// bun's comment, from Comment() or the context, stays first and ours is
	// appended at the end, so both reach pg_stat_statements and the reader
	// takes ours.
	for fn, prefix := range map[string]string{
		"blog.RecentTitles": "/* recent titles */ SELECT",
		"blog.AuthorNames":  "/* author names */ SELECT",
	} {
		if got := statementsLike(stmts, "func_name='"+fn+"'"); len(got) != 1 || !strings.HasPrefix(got[0], prefix) {
			t.Errorf("%s: want one statement starting with %q, got %q", fn, prefix, got)
		}
	}
}
