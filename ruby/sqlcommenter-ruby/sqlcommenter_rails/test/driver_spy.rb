# frozen_string_literal: true

require "pg"

# Records the text of every statement the pg driver sends, with the thread that sent it.
# pg_stat_statements keeps one text per statement and pg_prepared_statements shows only the
# reading session's own, so a test that compares call sites or concurrent requests reads this.
module DriverSpy
  Sent = Struct.new(:thread, :sql)

  @mutex = Mutex.new
  @sent = nil

  class << self
    # Every statement sent while the block runs, on any thread.
    def record
      @mutex.synchronize { @sent = [] }
      yield
      @mutex.synchronize { @sent.tap { @sent = nil } }
    end

    # What has been sent so far, while #record runs.
    def so_far
      @mutex.synchronize { @sent.dup }
    end

    def sent(sql)
      @mutex.synchronize { @sent&.push(Sent.new(Thread.current, sql)) }
    end
  end

  # Executing a prepared statement sends only its name, so the text it was prepared with is
  # recorded for each execution, as the server runs it.
  module Connection
    def prepare(name, sql, *rest)
      (@driver_spy_prepared ||= {})[name] = sql
      super
    end

    def exec_prepared(name, *rest, &block)
      DriverSpy.sent(@driver_spy_prepared&.fetch(name, nil) || "unknown prepared statement #{name}")
      super
    end

    def exec_params(sql, *rest, &block)
      DriverSpy.sent(sql)
      super
    end

    def async_exec(sql, *rest, &block)
      DriverSpy.sent(sql)
      super
    end
  end
end

PG::Connection.prepend(DriverSpy::Connection)
