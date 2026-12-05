# frozen_string_literal: true

# Reads back what pg_stat_statements recorded, the way Query Doctor reads it.
#
# Needs a Postgres with pg_stat_statements loaded, named in SQLCOMMENTER_PG as
# `user:password@host:port/db`; without it the tests that use this are skipped, unless
# SQLCOMMENTER_REQUIRE_PG is set, as CI sets it, and then they fail.
if ENV["SQLCOMMENTER_PG"]
  ENV["RAILS_ENV"] = "test"
  require_relative "driver_spy"
  require_relative "../dummy/config/environment"
end

module RecordedStatements
  REPORT = File.expand_path("../dummy/app/services/report.rb", __dir__)
  # Outside test/, so its paths read as app code, not test code, to Query Doctor.
  DUMMY = File.expand_path("../dummy", __dir__)

  # Once per process: every test class shares the tables, and recreating them under a
  # prepared statement would only test Postgres.
  def self.create_schema
    @create_schema ||= ActiveRecord::Base.connection.execute(<<~SQL)
      DROP TABLE IF EXISTS comments, posts, authors;
      CREATE TABLE authors (id bigserial PRIMARY KEY, name text);
      CREATE TABLE posts (id bigserial PRIMARY KEY, title text, author_id bigint REFERENCES authors, updated_at timestamp);
      CREATE TABLE comments (id bigserial PRIMARY KEY, post_id bigint REFERENCES posts, body text);
      INSERT INTO authors (name) VALUES ('a'), ('b');
      INSERT INTO posts (title, author_id) VALUES ('x', 1), ('y', 2), ('z', 1);
    SQL
  end

  def setup
    unless ENV["SQLCOMMENTER_PG"]
      flunk "SQLCOMMENTER_REQUIRE_PG is set but SQLCOMMENTER_PG is not" if ENV["SQLCOMMENTER_REQUIRE_PG"]
      skip "SQLCOMMENTER_PG is not set"
    end
    RecordedStatements.create_schema
    # pg_stat_statements keeps one text per queryid, and the comment is not part of it.
    reset_statements
    super
  end

  def reset_statements
    connection.execute("SELECT pg_stat_statements_reset()")
  end

  def connection
    ActiveRecord::Base.connection
  end

  # The one statement pg_stat_statements recorded whose text matches `pattern`.
  def recorded(pattern)
    texts = connection.select_values(
      "SELECT query FROM pg_stat_statements WHERE query ~ #{connection.quote(pattern)} AND query !~ 'pg_stat_statements'",
    )
    assert_equal 1, texts.size, texts.inspect
    File.write(ENV["SQLCOMMENTER_DUMP"], "#{texts.first.tr("\n", " ")}\n", mode: "a") if ENV["SQLCOMMENTER_DUMP"]
    texts.first
  end

  # Query Doctor's reading of a trailing SQLCommenter comment (core/src/sql/analyzer.ts).
  def read_tags(text)
    pairs = read_pairs(text)
    assert_equal pairs.map(&:first).uniq, pairs.map(&:first), "a key is sent once: #{text}"
    pairs.to_h
  end

  def read_pairs(text)
    trimmed = text.rstrip
    start = trimmed.rindex("/*")
    finish = trimmed.rindex("*/")
    assert start && finish, text
    assert_includes ["", ";"], trimmed[(finish + 2)..].strip, text
    trimmed[(start + 2)...finish].strip.split(",").map do |pair|
      key, value = pair.split("=")
      value = value.delete_prefix("'").delete_suffix("'")
      [decode(key.strip), decode(value)]
    end
  end

  def decode(text)
    URI.decode_uri_component(text.gsub("\\'", "'"))
  end

  # Query Doctor's `callerPath`, plus the line it strips off.
  def call_site(file_tag)
    first = file_tag.split(";").first.strip
    match = first.match(/:(\d+)(?::\d+)?\z/)
    [match.pre_match, match[1].to_i]
  end

  def line_of(path, text)
    lines = File.readlines(path).each_with_index.filter_map { |line, index| index + 1 if line.include?(text) }
    assert_equal 1, lines.size, "#{text.inspect} is on one line of #{path}"
    lines.first
  end

  # Ruby 3.4 labels name the owner; 3.3 gives only the method.
  def expected_func_name(qualified)
    RUBY_VERSION >= "3.4" ? qualified : qualified.split(/[#.]/).last
  end
end
