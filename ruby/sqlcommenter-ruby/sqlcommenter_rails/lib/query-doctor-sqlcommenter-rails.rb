# frozen_string_literal: true

# Bundler.require loads a gem by requiring its name, so without this file
# `gem "query-doctor-sqlcommenter-rails"` would load nothing and the railtie would never run.
require_relative "sqlcommenter_rails"
