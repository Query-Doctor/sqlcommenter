module github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql/route/gorillaroute

go 1.24

require (
	github.com/gorilla/mux v1.8.1
	github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql v0.0.0
)

replace github.com/query-doctor/sqlcommenter/go/sqlcommenter-sql => ../..
