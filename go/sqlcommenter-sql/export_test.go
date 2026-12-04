package sqlcommenter

import "database/sql/driver"

// DisableCache makes a wrapped connector resolve the caller on every
// statement, for the benchmark.
func DisableCache(c driver.Connector) { c.(*connector).c.r.noCache = true }
