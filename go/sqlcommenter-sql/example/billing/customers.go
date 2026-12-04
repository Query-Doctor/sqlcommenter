// Package billing is application code using ent, for the integration test
// that checks ent's frames and its generated code are skipped. Each
// statement's line carries an "at:" marker the test looks up.
package billing

import (
	"context"

	"github.com/acme/shop/ent"
	"github.com/acme/shop/ent/customer"
)

type Service struct {
	Client *ent.Client
}

// Migrate creates the tables through ent's generated migrate package.
func Migrate(ctx context.Context, client *ent.Client) error {
	return client.Schema.Create(ctx) // at:Migrate
}

func (s *Service) SignUp(ctx context.Context, email string) (*ent.Customer, error) {
	return s.Client.Customer.Create().SetEmail(email).Save(ctx) // at:SignUp
}

func (s *Service) FindCustomer(ctx context.Context, email string) (*ent.Customer, error) {
	return s.Client.Customer.Query().Where(customer.Email(email)).Only(ctx) // at:FindCustomer
}
