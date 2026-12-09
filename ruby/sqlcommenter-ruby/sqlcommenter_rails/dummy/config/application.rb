# frozen_string_literal: true

require "rails"
require "active_record/railtie"
require "action_controller/railtie"
require "sqlcommenter_rails"
require_relative "../lib/session_lookup"
require_relative "../engines/blog/lib/blog/engine"

module Dummy
  class Application < Rails::Application
    config.load_defaults Rails::VERSION::STRING.to_f
    config.root = File.expand_path("..", __dir__)
    config.eager_load = false
    config.logger = Logger.new(nil)
    # A failing action raises in the test instead of rendering an error page.
    config.action_dispatch.show_exceptions = :none
    # Used by the tests that turn error pages on.
    config.exceptions_app = routes
    # Off by default, as in a new app; one test turns it on in a separate process.
    config.active_record.query_log_tags_enabled = ENV["DUMMY_QUERY_LOG_TAGS"] == "1"
    # load_async runs nothing on another thread without an executor.
    config.active_record.async_query_executor = :global_thread_pool
    config.middleware.use SessionLookup
  end
end
