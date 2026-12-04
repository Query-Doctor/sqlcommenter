# frozen_string_literal: true

# A statement sent while a controller action runs carries the request's route pattern, method,
# controller and action, and prepared statements keep working with them.
require_relative "test_helper"
require_relative "recorded_statements"
require "action_dispatch/testing/integration"

class RequestKeysTest < ActionDispatch::IntegrationTest
  include RecordedStatements

  POST_BY_ID = '"posts"\."id" = \$1'

  # The test runs inside one executor, whose query cache would span all its requests and
  # answer a repeated find without sending it. With it off, each request's executor turns on a
  # cache of its own and clears it at the end, as in an app.
  def setup
    super
    ActiveRecord::Base.connection_pool.disable_query_cache!
  end

  def test_a_request_sends_its_route_pattern_method_controller_and_action
    get "/posts/2"
    assert_equal "y", response.body
    tags = read_tags(recorded(POST_BY_ID))
    assert_equal({ "action" => "show", "controller" => "posts", "method" => "GET", "route" => "/posts/:id(.:format)" },
                 tags.slice("action", "controller", "method", "route"))
    assert_equal [REPORT, line_of(REPORT, "Post.find")], call_site(tags["file"])
  end

  def test_the_method_is_the_request_s
    patch "/posts/2"
    assert_equal "y", response.body
    tags = read_tags(recorded(POST_BY_ID))
    assert_equal({ "action" => "update", "method" => "PATCH", "route" => "/posts/:id(.:format)" },
                 tags.slice("action", "method", "route"))
  end

  def test_a_head_request_is_served_by_the_get_route_and_keeps_its_method
    head "/posts/2"
    tags = read_tags(recorded(POST_BY_ID))
    assert_equal({ "action" => "show", "method" => "HEAD", "route" => "/posts/:id(.:format)" },
                 tags.slice("action", "method", "route"))
  end

  def test_a_method_override_sends_the_overriding_method
    post "/posts/2", params: { _method: "patch" }
    tags = read_tags(recorded(POST_BY_ID))
    assert_equal({ "action" => "update", "method" => "PATCH" }, tags.slice("action", "method"))
  end

  def test_one_call_site_reached_from_two_routes_sends_each_route
    get "/posts/1"
    assert_equal "/posts/:id(.:format)", read_tags(recorded(POST_BY_ID))["route"]
    reset_statements
    get "/authors/1/posts/1"
    assert_equal "/authors/:author_id/posts/:id(.:format)", read_tags(recorded(POST_BY_ID))["route"]
  end

  def test_each_route_prepares_its_statement_once_and_reuses_it
    assert connection.prepared_statements, "request keys must not turn prepared statements off"
    connection.clear_cache!
    %w[1 2 3].each { |id| get "/posts/#{id}" }
    get "/authors/1/posts/2"
    # Postgres counts each prepared statement's executions as the plans it chose for them.
    executions = connection.select_rows(<<~SQL).map { |statement, count| [read_tags(statement)["route"], count] }
      SELECT statement, generic_plans + custom_plans FROM pg_prepared_statements
      WHERE statement ~ #{connection.quote(POST_BY_ID)} ORDER BY prepare_time
    SQL
    assert_equal [["/posts/:id(.:format)", 3], ["/authors/:author_id/posts/:id(.:format)", 1]], executions
  end

  def test_a_statement_after_the_request_has_no_request_keys
    get "/posts/1"
    connection.select_value("SELECT 1 AS after_the_request")
    tags = read_tags(recorded("after_the_request"))
    assert_equal [], tags.keys & SqlcommenterRails::RequestTags::KEYS, tags.inspect
    assert_equal File.expand_path(__FILE__), call_site(tags["file"]).first
  end
end
