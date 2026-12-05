# SQLCommenter in Ruby

[query-doctor-sqlcommenter-rails](sqlcommenter_rails/README.md) tags every statement Active
Record sends with the file, line and method that issued it, and the route, method, controller and
action of the request, on Rails 7.2 to 8.1, with prepared statements left on.

The Marginalia-based gems this directory used to hold are gone. Marginalia has had no release
since 2021 and was folded into Rails 7 as `ActiveRecord::QueryLogs`; OpenCensus for Ruby is
archived.
