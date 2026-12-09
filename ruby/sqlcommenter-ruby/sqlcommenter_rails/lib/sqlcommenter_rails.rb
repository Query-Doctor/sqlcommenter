# frozen_string_literal: true

require_relative "sqlcommenter_rails/version"
require_relative "sqlcommenter_rails/async_select"
require_relative "sqlcommenter_rails/caller_finder"
require_relative "sqlcommenter_rails/comment"
require_relative "sqlcommenter_rails/engine_mount"
require_relative "sqlcommenter_rails/request_tags"
require_relative "sqlcommenter_rails/transformer"

# Tags every statement Active Record sends with the app code that issued it.
module SqlcommenterRails
  class ConfigurationError < StandardError; end

  CALLER_KEY = :sqlcommenter_rails_caller
  DB_DRIVER = "activerecord"

  # The same tags as query log tags, for an app that turned those on. The two procs read the
  # caller the Transformer found for the statement being tagged.
  QUERY_LOG_TAGS = {
    db_driver: DB_DRIVER,
    file: -> { SqlcommenterRails.current_caller&.file },
    func_name: -> { SqlcommenterRails.current_caller&.func_name },
  }.freeze

  # Query log tags hand a one-argument proc the ExecutionContext. Added only where the app's
  # own list lacks the key: Rails adds `controller` and `action` itself when it can.
  REQUEST_QUERY_LOG_TAGS = RequestTags::KEYS.to_h do |key|
    [key.to_sym, ->(context) { RequestTags.from(context)[key] }]
  end.freeze

  class << self
    def tags(found, request = {})
      { "db_driver" => DB_DRIVER, "file" => found&.file, "func_name" => found&.func_name, **request }
    end

    def current_caller
      Thread.current[CALLER_KEY]
    end

    def with_caller(found)
      Thread.current[CALLER_KEY] = found
      yield
    ensure
      Thread.current[CALLER_KEY] = nil
    end

    # Checked only when the app turned query log tags on. Each setting refused here would
    # make the tags unreadable or wrong.
    def check_config!(config)
      if config.query_log_tags_format != :sqlcommenter
        raise ConfigurationError, "query-doctor-sqlcommenter-rails needs config.active_record.query_log_tags_format = :sqlcommenter " \
                                  "(it is #{config.query_log_tags_format.inspect}); Query Doctor cannot read the legacy format"
      end
      if config.query_log_tags_prepend_comment
        raise ConfigurationError, "query-doctor-sqlcommenter-rails needs config.active_record.query_log_tags_prepend_comment off; " \
                                  "Query Doctor reads only a comment at the end of the statement"
      end
      if config.cache_query_log_tags
        raise ConfigurationError, "query-doctor-sqlcommenter-rails needs config.active_record.cache_query_log_tags off; " \
                                  "a cached comment would give every statement the first one's file"
      end
      nil
    end
  end
end

require_relative "sqlcommenter_rails/railtie"
