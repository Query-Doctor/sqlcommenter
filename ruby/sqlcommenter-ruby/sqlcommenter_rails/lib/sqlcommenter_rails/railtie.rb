# frozen_string_literal: true

require "rails"
require "active_record/railtie"

module SqlcommenterRails
  class Railtie < ::Rails::Railtie
    config.app_middleware.insert_before 0, RequestTags::Middleware
    ::Rails::Engine.prepend(EngineMount)

    initializer "sqlcommenter_rails.transformer", after: "active_record.query_log_tags_config" do
      # Runs after Active Record's own after_initialize, which adds QueryLogs to the
      # transformers when the app turned query log tags on.
      config.after_initialize do |app|
        SqlcommenterRails.install(app.config.active_record, Rails.root.to_s)
      end
    end
  end

  # Query log tags are not turned on here: Rails turns prepared statements off with them.
  def self.install(config, root)
    ActiveRecord::ConnectionAdapters::AbstractAdapter.prepend(AsyncSelect) if ActiveRecord.version < Gem::Version.new("8.0")
    finder = CallerFinder.new(root: root, library_dirs: library_dirs)
    index = ActiveRecord.query_transformers.index(ActiveRecord::QueryLogs)
    if index.nil?
      ActiveRecord.query_transformers << Transformer.new(finder)
      return
    end

    check_config!(config)
    present = ActiveRecord::QueryLogs.tags.flat_map { |tag| tag.is_a?(Hash) ? tag.keys : [tag] }.map(&:to_sym)
    ActiveRecord::QueryLogs.tags = ActiveRecord::QueryLogs.tags + [QUERY_LOG_TAGS.merge(REQUEST_QUERY_LOG_TAGS.except(*present))]
    ActiveRecord.query_transformers[index] = Transformer.new(finder, query_logs: ActiveRecord::QueryLogs)
  end

  # Installed gems, Bundler's git checkouts, the standard library and this package.
  def self.library_dirs
    dirs = Gem.path | [Gem.default_dir]
    dirs << Bundler.bundle_path.to_s if defined?(Bundler)
    dirs << RbConfig::CONFIG["rubylibprefix"]
    dirs << File.expand_path("..", __dir__)
    dirs.compact.uniq
  end
end
