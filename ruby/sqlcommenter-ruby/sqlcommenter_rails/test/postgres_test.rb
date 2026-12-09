# frozen_string_literal: true

# End to end: the comment reaches Postgres and Query Doctor reads the call site from it.
require_relative "test_helper"
require_relative "recorded_statements"

class PostgresTest < Minitest::Test
  include RecordedStatements

  HERE = File.expand_path(__FILE__)

  def test_a_plain_query_names_the_test_file
    line = __LINE__ + 1
    connection.select_value("SELECT 1 AS plain_query")
    tags = read_tags(recorded("plain_query"))
    assert_equal [HERE, line], call_site(tags["file"])
    assert_equal "activerecord", tags["db_driver"]
    refute tags.key?("application"), "query log tags stay off unless the app turns them on"
  end

  def test_a_relation_names_the_app_line
    Report.titled("x")
    tags = read_tags(recorded('"posts"\."title"'))
    assert_equal [REPORT, line_of(REPORT, "Post.where(title: title)")], call_site(tags["file"])
    assert_equal expected_func_name("Report.titled"), tags["func_name"]
  end

  def test_prepared_statements_stay_on_and_a_call_site_reuses_its_statement
    assert connection.prepared_statements, "installing the gem must not turn prepared statements off"
    connection.clear_cache!
    Report.titled("x")
    Report.titled("y")
    Report.titled("z")
    prepared = connection.select_values(
      "SELECT statement FROM pg_prepared_statements WHERE statement LIKE '%\"posts\".\"title\" = $1%'",
    )
    assert_equal 1, prepared.size, prepared.inspect
    assert_equal [REPORT, line_of(REPORT, "Post.where(title: title)")], call_site(read_tags(prepared.first)["file"])
    calls = connection.select_value(
      "SELECT calls FROM pg_stat_statements WHERE query LIKE '%\"posts\".\"title\" = $1%' AND query NOT LIKE '%pg_prepared%'",
    )
    assert_equal 3, calls
  end

  def test_a_lazy_belongs_to_names_the_line_that_touched_it
    posts = Post.order(:id).to_a
    connection.execute("SELECT pg_stat_statements_reset()")
    names = posts.map { |post| Report.author_name(post) }
    assert_equal %w[a b a], names
    text = recorded('FROM "authors"')
    assert_match(%r{LIMIT \$\d+/\*}, text, "the comment follows the whole statement")
    tags = read_tags(text)
    assert_equal [REPORT, line_of(REPORT, "post.author.name")], call_site(tags["file"])
    assert_equal expected_func_name("Report.author_name"), tags["func_name"]
  end

  def test_a_lazy_load_in_a_view_names_the_template_line
    post = Post.find_by!(title: "y")
    connection.execute("SELECT pg_stat_statements_reset()")
    html = ApplicationController.render(template: "reports/author", assigns: { post: post })
    assert_includes html, "<p>b</p>"
    tags = read_tags(recorded('FROM "authors"'))
    assert_equal [File.join(DUMMY, "app/views/reports/author.html.erb"), 2], call_site(tags["file"])
    refute tags.key?("func_name"), "a compiled template's method name is generated: #{tags.inspect}"
  end

  def test_raw_sql_ending_in_a_semicolon_gets_its_comment_before_the_semicolon
    sent = DriverSpy.record { Report.raw_count }
    text = sent.map(&:sql).grep(/raw_count/).sole
    assert_match(%r{\ASELECT count\(\*\) AS raw_count FROM posts/\*[^;]*\*/;\z}, text)
    tags = read_tags(recorded("raw_count"))
    assert_equal [REPORT, line_of(REPORT, "raw_count FROM")], call_site(tags["file"])
    assert_equal expected_func_name("Report.raw_count"), tags["func_name"]
  end

  def test_a_statement_already_ending_in_a_comment_is_sent_unchanged
    Report.already_commented
    assert_equal "SELECT $1 AS already_commented /* mine */", recorded("already_commented")
  end

  def test_a_query_in_a_block_is_named_after_the_method_holding_it
    [1].each { connection.select_value("SELECT 1 AS in_a_block") }
    tags = read_tags(recorded("in_a_block"))
    assert_equal HERE, call_site(tags["file"]).first
    assert_equal expected_func_name("PostgresTest.test_a_query_in_a_block_is_named_after_the_method_holding_it"), tags["func_name"]
  end

  def test_an_app_with_query_log_tags_gets_one_comment_holding_both
    script = File.join(DUMMY, "script/query_log_tags.rb")
    output = IO.popen({ "RAILS_ENV" => "test", "DUMMY_QUERY_LOG_TAGS" => "1" },
                      [RbConfig.ruby, "-I", File.expand_path("../lib", __dir__), script], &:read)
    assert $?.success?, output
    assert_includes output, "prepared_statements=false", "Rails turns them off with query log tags"
    tags = read_tags(recorded("query_log_tags_mode"))
    assert_equal({ "application" => "Dummy", "db_driver" => "activerecord", "team" => "billing" },
                 tags.slice("application", "db_driver", "team"))
    assert_equal [script, line_of(script, "query_log_tags_mode")], call_site(tags["file"])
    refute tags.key?("route"), "outside a request: #{tags.inspect}"
    assert_equal [], tags.keys & %w[tenant region], "an empty value is left out: #{tags.inspect}"

    tags = read_tags(recorded("session_lookup"))
    assert_equal({ "method" => "GET" }, tags.slice("action", "controller", "method", "route"), "before the router")

    # read_tags also refuses a key sent twice, as Rails' `controller` and the package's would be.
    tags = read_tags(recorded('"posts"\."id" = \$1'))
    assert_equal({ "action" => "show", "controller" => "posts", "method" => "GET", "route" => "/posts/:id(.:format)", "team" => "billing" },
                 tags.slice("action", "controller", "method", "route", "team"))
    assert_equal [REPORT, line_of(REPORT, "Post.find")], call_site(tags["file"])
  end

  def test_characters_encoders_disagree_on_decode_back
    path = File.expand_path("../dummy/script/it's 100% (odd)!.rb", __dir__)
    load path
    text = recorded("\"posts\"\\.\"title\"")
    assert_includes text, "it\\'s%20100%25%20(odd)!.rb%3A4'*/", "encoded as encodeURIComponent does"
    assert_equal [path, 4], call_site(read_tags(text)["file"])
  end

  def test_a_query_whose_only_app_frame_is_an_entry_script_has_no_file
    script = File.expand_path("../dummy/bin/boot_query", __dir__)
    assert system({ "RAILS_ENV" => "test" }, RbConfig.ruby, "-I", File.expand_path("../lib", __dir__), script), "boot_query failed"
    tags = read_tags(recorded("boot_query"))
    refute tags.key?("file"), tags.inspect
    assert_equal "activerecord", tags["db_driver"]
  end
end
