// Package accounts is application code using GORM, for the integration test
// that checks GORM's own frames are skipped. Each statement's line carries an
// "at:" marker the test looks up.
package accounts

import (
	"context"

	"gorm.io/gorm"
)

type Account struct {
	ID    int64 `gorm:"primaryKey"`
	Email string
	Plan  string
}

type Repo struct {
	DB *gorm.DB
}

func (r *Repo) FindByEmail(ctx context.Context, email string) (Account, error) {
	var a Account
	err := r.DB.WithContext(ctx).Where("email = ?", email).First(&a).Error // at:FindByEmail
	return a, err
}

func (r *Repo) Open(ctx context.Context, email, plan string) (Account, error) {
	a := Account{Email: email, Plan: plan}
	err := r.DB.WithContext(ctx).Create(&a).Error // at:Open
	return a, err
}
