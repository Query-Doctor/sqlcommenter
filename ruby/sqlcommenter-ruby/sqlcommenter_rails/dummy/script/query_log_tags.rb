# frozen_string_literal: true

# Run with DUMMY_QUERY_LOG_TAGS=1: an app that turned Rails' query log tags on itself.
require_relative "../config/environment"
require "action_dispatch/testing/integration"
puts "prepared_statements=#{ActiveRecord::Base.connection.prepared_statements}"
ActiveRecord::Base.connection.select_value("SELECT 1 AS query_log_tags_mode")
ActionDispatch::Integration::Session.new(Rails.application).get("/posts/2")
