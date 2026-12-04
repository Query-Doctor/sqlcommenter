package billing

import (
	"context"

	"github.com/acme/shop/ent"
	"github.com/acme/shop/ent/customer"
)

// IssueInvoice inserts an invoice inside a transaction run by withTx, so the
// statement is sent from a closure.
func (s *Service) IssueInvoice(ctx context.Context, customerID, total int) error {
	return withTx(ctx, s.Client, func(tx *ent.Tx) error {
		_, err := tx.Invoice.Create().SetCustomerID(customerID).SetTotal(total).Save(ctx) // at:IssueInvoice
		return err
	})
}

// CustomerInvoices walks the invoices edge of a customer already loaded.
func CustomerInvoices(ctx context.Context, c *ent.Customer) ([]*ent.Invoice, error) {
	return c.QueryInvoices().All(ctx) // at:CustomerInvoices
}

// CustomersWithInvoices eager-loads the invoices edge: ent sends a second
// statement for the invoices from inside its generated code.
func (s *Service) CustomersWithInvoices(ctx context.Context) ([]*ent.Customer, error) {
	return s.Client.Customer.Query().WithInvoices().Order(customer.ByID()).All(ctx) // at:CustomersWithInvoices
}

func withTx(ctx context.Context, client *ent.Client, fn func(*ent.Tx) error) error {
	tx, err := client.Tx(ctx)
	if err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}
