package shop_test

import (
	"context"
	"testing"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/acme/shop/billing"
	"github.com/acme/shop/ent"
)

// TestEntTagsNameTheApplication runs ent's migration, a create, a query, a
// transaction, an edge walk and an eager load, and checks every statement
// names the billing function that sent it: never ent, its generated code
// (package ent and below, in this module) or the migration library under it.
func TestEntTagsNameTheApplication(t *testing.T) {
	db, admin := openTagged(t, "DROP TABLE IF EXISTS invoices, customers")
	client := ent.NewClient(ent.Driver(entsql.OpenDB(dialect.Postgres, db)))
	ctx := context.Background()

	if err := billing.Migrate(ctx, client); err != nil {
		t.Fatal(err)
	}
	s := &billing.Service{Client: client}
	c, err := s.SignUp(ctx, "ada@acme.test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.FindCustomer(ctx, "ada@acme.test"); err != nil {
		t.Fatal(err)
	}
	if err := s.IssueInvoice(ctx, c.ID, 42); err != nil {
		t.Fatal(err)
	}
	if inv, err := billing.CustomerInvoices(ctx, c); err != nil || len(inv) != 1 {
		t.Fatalf("CustomerInvoices = %v, %v", inv, err)
	}
	cs, err := s.CustomersWithInvoices(ctx)
	if err != nil || len(cs) != 1 || len(cs[0].Edges.Invoices) != 1 {
		t.Fatalf("CustomersWithInvoices = %v, %v", cs, err)
	}

	stmts := checkTags(t, admin, map[string]string{
		"billing.Migrate":                          at(t, "billing/customers.go", "Migrate"),
		"billing.(*Service).SignUp":                at(t, "billing/customers.go", "SignUp"),
		"billing.(*Service).FindCustomer":          at(t, "billing/customers.go", "FindCustomer"),
		"billing.(*Service).IssueInvoice":          at(t, "billing/invoices.go", "IssueInvoice"),
		"billing.CustomerInvoices":                 at(t, "billing/invoices.go", "CustomerInvoices"),
		"billing.(*Service).CustomersWithInvoices": at(t, "billing/invoices.go", "CustomersWithInvoices"),
	})
	// The eager load sends two statements from one line.
	if n := len(statementsLike(stmts, "func_name='billing.(*Service).CustomersWithInvoices'")); n != 2 {
		t.Errorf("CustomersWithInvoices recorded %d statements, want 2", n)
	}
}
