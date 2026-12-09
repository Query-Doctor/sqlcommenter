# frozen_string_literal: true

require_relative "test_helper"

class CommentTest < Minitest::Test
  def test_encodes_like_encode_uri_component_then_escapes_quotes
    # encodeURIComponent("/srv/it's 100% (odd)!*~.rb:4") is %2Fsrv%2Fit's%20100%25%20(odd)!*~.rb%3A4
    assert_equal "%2Fsrv%2Fit\\'s%20100%25%20(odd)!*~.rb%3A4", SqlcommenterRails::Comment.encode("/srv/it's 100% (odd)!*~.rb:4")
  end

  def test_encodes_utf8_bytes_and_the_characters_that_split_pairs
    assert_equal "caf%C3%A9%2C%3D%2F%3F%23", SqlcommenterRails::Comment.encode("café,=/?#")
  end

  def test_sorts_pairs_and_leaves_out_nil_values
    comment = SqlcommenterRails::Comment.serialize("func_name" => "Report.titles", "db_driver" => "activerecord", "file" => nil)
    assert_equal "/*db_driver='activerecord',func_name='Report.titles'*/", comment
  end

  def test_leaves_out_empty_values
    assert_equal "/*db_driver='activerecord'*/", SqlcommenterRails::Comment.serialize("db_driver" => "activerecord", "func_name" => "", "route" => nil)
  end

  def test_no_tags_make_no_comment
    assert_equal "", SqlcommenterRails::Comment.serialize("file" => nil)
    assert_equal "", SqlcommenterRails::Comment.serialize("file" => "")
  end
end

class TransformerTest < Minitest::Test
  class FixedFinder
    def find(_locations)
      SqlcommenterRails::Caller.new("/srv/app/x.rb:1", "X.y")
    end
  end

  TAGS = "/*db_driver='activerecord',file='%2Fsrv%2Fapp%2Fx.rb%3A1',func_name='X.y'*/"

  def transform(sql)
    SqlcommenterRails::Transformer.new(FixedFinder.new).call(sql, nil)
  end

  def test_appends_the_comment
    assert_equal "SELECT 1#{TAGS}", transform("SELECT 1")
  end

  def test_keeps_a_trailing_semicolon_last
    assert_equal "SELECT 1#{TAGS};", transform("SELECT 1;")
    assert_equal "SELECT 1#{TAGS};", transform("SELECT 1 ;\n")
  end

  def test_leaves_a_statement_that_already_ends_in_a_comment_unchanged
    assert_equal "SELECT 1 /* mine */", transform("SELECT 1 /* mine */")
    assert_equal "SELECT 1 /* mine */;", transform("SELECT 1 /* mine */;")
  end

  def test_a_comment_inside_the_statement_does_not_count
    assert_equal "SELECT /*+ hint */ 1#{TAGS}", transform("SELECT /*+ hint */ 1")
  end
end

class QueryLogsTransformerTest < Minitest::Test
  # Stands in for ActiveRecord::QueryLogs: appends a comment naming the caller it was handed.
  class QueryLogs
    def self.call(sql, _connection)
      "#{sql} /*file='#{SqlcommenterRails.current_caller&.file}'*/"
    end
  end

  def transform(sql)
    SqlcommenterRails::Transformer.new(TransformerTest::FixedFinder.new, query_logs: QueryLogs).call(sql, nil)
  end

  def test_hands_the_caller_to_query_logs_and_keeps_the_semicolon_last
    assert_equal "SELECT 1 /*file='/srv/app/x.rb:1'*/;", transform("SELECT 1;")
  end

  def test_leaves_a_statement_that_already_ends_in_a_comment_unchanged
    assert_equal "SELECT 1 /* mine */", transform("SELECT 1 /* mine */")
  end

  # Rails leaves out a tag whose value is nil, and sends one whose value is "" as `key=''`.
  class EmptyTags
    def self.call(sql, _connection)
      "#{sql} /*application='Shop',team='',tenant=''*/"
    end
  end

  class OnlyEmptyTags
    def self.call(sql, _connection)
      "#{sql} /*team=''*/"
    end
  end

  def test_leaves_out_a_tag_rails_sends_empty
    transformer = SqlcommenterRails::Transformer.new(TransformerTest::FixedFinder.new, query_logs: EmptyTags)
    assert_equal "SELECT 1 /*application='Shop'*/;", transformer.call("SELECT 1;", nil)
    transformer = SqlcommenterRails::Transformer.new(TransformerTest::FixedFinder.new, query_logs: OnlyEmptyTags)
    assert_equal "SELECT 1;", transformer.call("SELECT 1;", nil)
  end

  def test_the_caller_is_cleared_after_the_statement
    transform("SELECT 1")
    assert_nil SqlcommenterRails.current_caller
  end
end

class ConfigCheckTest < Minitest::Test
  Config = Struct.new(:query_log_tags_format, :query_log_tags_prepend_comment, :cache_query_log_tags)

  def check(**overrides)
    SqlcommenterRails.check_config!(Config.new(:sqlcommenter, false, false).tap { |c| overrides.each { |k, v| c[k] = v } })
  end

  def test_accepts_the_sqlcommenter_format_appended_and_uncached
    assert_nil check
  end

  def test_refuses_the_legacy_format
    error = assert_raises(SqlcommenterRails::ConfigurationError) { check(query_log_tags_format: :legacy) }
    assert_match "query_log_tags_format = :sqlcommenter", error.message
  end

  def test_refuses_a_prepended_comment
    error = assert_raises(SqlcommenterRails::ConfigurationError) { check(query_log_tags_prepend_comment: true) }
    assert_match "query_log_tags_prepend_comment", error.message
  end

  def test_refuses_cached_tags
    error = assert_raises(SqlcommenterRails::ConfigurationError) { check(cache_query_log_tags: true) }
    assert_match "cache_query_log_tags", error.message
  end
end
