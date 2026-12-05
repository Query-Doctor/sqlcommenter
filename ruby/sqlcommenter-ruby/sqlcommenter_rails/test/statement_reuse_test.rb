# frozen_string_literal: true

# Two call sites that build the same SQL send two texts, and prepared statements keep them apart.
require_relative "test_helper"
require_relative "recorded_statements"

class StatementReuseTest < Minitest::Test
  include RecordedStatements

  BY_AUTHOR = '"posts"\."author_id" = \$1'

  def test_the_same_sql_from_two_call_sites_sends_each_call_site
    sent = DriverSpy.record do
      Report.posts_by(1)
      Report.posts_for_digest(1)
    end
    texts = sent.map(&:sql).grep(Regexp.new(BY_AUTHOR))
    assert_equal [posts_by, posts_for_digest], texts.map { |text| call_site(read_tags(text)["file"]) }
    assert_equal [expected_func_name("Report.posts_by"), expected_func_name("Report.posts_for_digest")],
                 texts.map { |text| read_tags(text)["func_name"] }
    # pg_stat_statements keeps the first text it records for a statement, and the comment is
    # not part of the statement, so the second call site is sent but not recorded (SPEC.md §3).
    assert_equal posts_by, call_site(read_tags(recorded(BY_AUTHOR))["file"])
  end

  def test_each_call_site_prepares_its_own_statement_and_reuses_it
    assert connection.prepared_statements, "installing the gem must not turn prepared statements off"
    connection.clear_cache!
    3.times do
      Report.posts_by(1)
      Report.posts_for_digest(2)
    end
    executions = connection.select_rows(<<~SQL).map { |statement, count| [call_site(read_tags(statement)["file"]), count] }
      SELECT statement, generic_plans + custom_plans FROM pg_prepared_statements
      WHERE statement ~ #{connection.quote(BY_AUTHOR)} ORDER BY prepare_time
    SQL
    assert_equal [[posts_by, 3], [posts_for_digest, 3]], executions
  end

  def posts_by
    [REPORT, line_of(REPORT, "def self.posts_by") + 1]
  end

  def posts_for_digest
    [REPORT, line_of(REPORT, "def self.posts_for_digest") + 1]
  end
end
