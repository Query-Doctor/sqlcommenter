package pgxcommenter

// DisableCache makes db and its transactions resolve the caller on every
// statement, for the benchmark.
// It gives db a resolver of its own, so the shared one keeps its cache.
func DisableCache(db *DB) {
	db.r = buildResolver(nil)
	db.r.DisableCache()
}
