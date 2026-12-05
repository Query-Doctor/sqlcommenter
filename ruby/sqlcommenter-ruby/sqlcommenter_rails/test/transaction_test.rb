# frozen_string_literal: true

# Statements sent inside a transaction, a savepoint, and at the commit name the app line that
# sent them, never Active Record's transaction code.
require_relative "test_helper"
require_relative "recorded_statements"

class TransactionTest < Minitest::Test
  include RecordedStatements

  INSERT = '^INSERT INTO "comments"'
  # Comment belongs_to :post, touch: true. Inside a transaction Active Record defers the touch to
  # the commit, so this UPDATE is the write a transaction flushes when it commits.
  TOUCH = '^UPDATE "posts" SET "updated_at"'

  def test_a_write_in_a_transaction_block_names_its_line
    Report.comment_in_transaction(1)
    tags = read_tags(recorded(INSERT))
    assert_equal [REPORT, line_of(REPORT, '"in a transaction block"')], call_site(tags["file"])
    assert_equal expected_func_name("Report.comment_in_transaction"), tags["func_name"]
    assert_every_statement_names_report
  end

  # Sent when the block returns, so it names the line that opened the block.
  def test_a_write_deferred_to_the_commit_of_a_block_names_the_block_s_line
    Report.comment_in_transaction(1)
    tags = read_tags(recorded(TOUCH))
    assert_equal [REPORT, line_of(REPORT, "ActiveRecord::Base.transaction do")], call_site(tags["file"])
    assert_equal expected_func_name("Report.comment_in_transaction"), tags["func_name"]
  end

  def test_writes_between_begin_and_commit_name_their_lines
    Report.comment_between_begin_and_commit(2)
    insert = read_tags(recorded(INSERT))
    assert_equal [REPORT, line_of(REPORT, '"between begin and commit"')], call_site(insert["file"])
    assert_equal expected_func_name("Report.comment_between_begin_and_commit"), insert["func_name"]
    touch = read_tags(recorded(TOUCH))
    assert_equal [REPORT, line_of(REPORT, "connection.commit_transaction")], call_site(touch["file"])
    assert_equal expected_func_name("Report.comment_between_begin_and_commit"), touch["func_name"]
    assert_every_statement_names_report
  end

  # Both writes send the same SQL, so the texts are read from the driver.
  def test_a_write_in_a_savepoint_names_its_line
    sent = DriverSpy.record { Report.comment_in_savepoint(1) }
    inserts = sent.map(&:sql).grep(Regexp.new(INSERT)).map { |text| read_tags(text) }
    assert_equal [[REPORT, line_of(REPORT, '"before the savepoint"')], [REPORT, line_of(REPORT, '"in a savepoint"')]],
                 inserts.map { |tags| call_site(tags["file"]) }
    assert_equal [expected_func_name("Report.comment_in_savepoint")] * 2, inserts.map { |tags| tags["func_name"] }
    assert_match(/\ASAVEPOINT /, recorded("^SAVEPOINT "), "the second write went through a savepoint")
    assert_every_statement_names_report
  end

  # BEGIN, SAVEPOINT and COMMIT included: none may name Active Record's own files. Before a
  # model's first statement, Rails 7.2 reads its settings and the catalog without running the
  # query transformers, so those statements carry no comment at all.
  def assert_every_statement_names_report
    texts = connection.select_values("SELECT query FROM pg_stat_statements WHERE query !~ 'pg_stat_statements'")
    File.write(ENV["SQLCOMMENTER_DUMP"], texts.map { |text| "#{text.tr("\n", " ")}\n" }.join, mode: "a") if ENV["SQLCOMMENTER_DUMP"]
    tagged, untagged = texts.partition { |text| text.rstrip.end_with?("*/") }
    refute_empty tagged
    tagged.each { |text| assert_equal REPORT, call_site(read_tags(text)["file"]).first, text }
    untagged.each { |text| assert_match(/\A(?:SHOW |SELECT .*\bpg_(?:class|attribute|index)\b)/m, text) }
  end
end
