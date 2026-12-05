# frozen_string_literal: true

# A statement sent from a thread other than the one that wrote the call: a thread the app
# started, Active Record's pool for load_async and async_count, and a pooled connection another
# thread used first.
require_relative "test_helper"
require_relative "recorded_statements"

class ThreadTest < Minitest::Test
  include RecordedStatements

  BY_AUTHOR = '"posts"\."author_id" = \$1'

  def test_a_query_on_a_thread_the_app_started_names_its_line
    assert_equal 1, Report.count_on_a_thread
    tags = read_tags(recorded('SELECT COUNT\(\*\) FROM "posts"'))
    assert_equal [REPORT, line_of(REPORT, "Thread.new")], call_site(tags["file"])
    assert_equal expected_func_name("Report.count_on_a_thread"), tags["func_name"]
  end

  # As in a job or a console: Active Record schedules async queries only inside the executor.
  def test_load_async_names_the_line_that_scheduled_it
    sent = DriverSpy.record do
      Rails.application.executor.wrap do
        relation = Report.titles_later(1)
        wait_for { DriverSpy.so_far.any? { |statement| statement.sql.match?(BY_AUTHOR) } }
        assert_equal %w[x z], relation.map(&:title).sort
      end
    end
    statement = sent.find { |each| each.sql.match?(BY_AUTHOR) }
    refute_equal Thread.current, statement.thread, "Active Record ran the query on its own pool"
    tags = read_tags(statement.sql)
    assert_equal [REPORT, line_of(REPORT, "load_async")], call_site(tags["file"])
    assert_equal expected_func_name("Report.titles_later"), tags["func_name"]
    assert_equal tags, read_tags(recorded(BY_AUTHOR)), "the text Postgres recorded"
  end

  def test_async_count_names_the_line_that_scheduled_it
    count = 'SELECT COUNT\(\*\) FROM "posts" WHERE "posts"\."author_id" = \$1'
    sent = DriverSpy.record do
      Rails.application.executor.wrap do
        promise = Report.count_later(1)
        wait_for { DriverSpy.so_far.any? { |statement| statement.sql.match?(count) } }
        assert_equal 2, promise.value
      end
    end
    statement = sent.find { |each| each.sql.match?(count) }
    refute_equal Thread.current, statement.thread, "Active Record ran the query on its own pool"
    tags = read_tags(statement.sql)
    assert_equal [REPORT, line_of(REPORT, "async_count")], call_site(tags["file"])
    assert_equal expected_func_name("Report.count_later"), tags["func_name"]
  end

  def test_a_pooled_connection_another_call_site_used_first_sends_its_own_tags
    pool = ActiveRecord::Base.connection_pool
    first = Thread.new do
      pool.with_connection do |connection|
        connection.clear_cache!
        Report.posts_by(1)
        connection.select_value("SELECT pg_backend_pid()")
      end
    end.value
    # The pool hands out the connection checked in last.
    second, prepared = Thread.new do
      pool.with_connection do |connection|
        Report.posts_for_digest(1)
        [connection.select_value("SELECT pg_backend_pid()"),
         connection.select_values("SELECT statement FROM pg_prepared_statements WHERE statement ~ #{connection.quote(BY_AUTHOR)}")]
      end
    end.value
    assert_equal first, second, "the second thread reused the first one's connection"
    assert_equal [[REPORT, line_of(REPORT, "def self.posts_by") + 1], [REPORT, line_of(REPORT, "def self.posts_for_digest") + 1]],
                 prepared.map { |text| call_site(read_tags(text)["file"]) }.sort
  end

  def wait_for
    deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + 5
    sleep 0.01 until yield || Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline
    assert yield, "timed out"
  end
end
