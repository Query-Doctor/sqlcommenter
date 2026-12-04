package sqlcommenter

import (
	"reflect"

	"github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/internal/callsite"
)

// dbDriver is the fixed db_driver tag value naming this integration.
const dbDriver = "database/sql"

var selfPackage = reflect.TypeOf(commenter{}).PkgPath()

func newResolver(skipPackages []string, skipPrefixes []string) *callsite.Resolver {
	return callsite.New(callsite.Config{
		Driver:       dbDriver,
		SkipPackages: append([]string{selfPackage, "database/sql"}, skipPackages...),
		SkipPrefixes: skipPrefixes,
	})
}
