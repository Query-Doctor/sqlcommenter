package accounts

import (
	"context"

	"gorm.io/gorm"
)

type PlanCount struct {
	Plan string
	N    int64
}

func PlanCounts(ctx context.Context, db *gorm.DB) ([]PlanCount, error) {
	var out []PlanCount
	err := db.WithContext(ctx).Raw("SELECT plan, count(*) AS n FROM accounts GROUP BY plan ORDER BY plan").Scan(&out).Error // at:PlanCounts
	return out, err
}

// LookupByEmail sends the same SQL as Repo.FindByEmail from another call site.
func LookupByEmail(ctx context.Context, db *gorm.DB, email string) (Account, error) {
	var a Account
	err := db.WithContext(ctx).Where("email = ?", email).First(&a).Error // at:LookupByEmail
	return a, err
}
