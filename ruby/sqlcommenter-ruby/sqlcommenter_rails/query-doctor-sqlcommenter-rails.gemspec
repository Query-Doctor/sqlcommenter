# frozen_string_literal: true

require_relative "lib/sqlcommenter_rails/version"

Gem::Specification.new do |spec|
  spec.name = "query-doctor-sqlcommenter-rails"
  spec.version = SqlcommenterRails::VERSION
  spec.authors = ["Query Doctor"]
  spec.summary = "Tags every SQL statement Active Record sends with the file and line that issued it"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.3"

  spec.files = Dir["lib/**/*.rb", "README.md"]
  spec.require_paths = ["lib"]

  spec.add_dependency "activerecord", ">= 7.2", "< 8.2"
  spec.add_dependency "railties", ">= 7.2", "< 8.2"
end
