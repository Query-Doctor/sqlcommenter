# frozen_string_literal: true

module SqlcommenterRails
  # Active Record 7.2 runs the query transformers for load_async and the async_* methods on the
  # thread that executes the query: a thread of its own pool, which holds neither the app's frames
  # nor its request. 8.0 and later run them on the thread that schedules the query; this does the
  # same on 7.2. The pool thread then finds the comment in place and leaves the statement alone.
  module AsyncSelect
    private

    def select(sql, name = nil, binds = [], prepare: false, async: false, allow_retry: false)
      if async && async_enabled?
        # Only this package's transformer: running the app's others twice may not be harmless.
        ActiveRecord.query_transformers.each { |transformer| sql = transformer.call(sql, self) if transformer.is_a?(Transformer) }
      end
      super
    end
  end
end
