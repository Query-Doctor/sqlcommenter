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
    assert_title_of(read_tags(recorded(POST_BY_ID)), "/posts/:id(.:format)")
    reset_statements
    get "/authors/1/posts/1"
    assert_title_of(read_tags(recorded(POST_BY_ID)), "/authors/:author_id/posts/:id(.:format)")
  end

  def test_concurrent_requests_on_two_routes_each_send_their_own_route
    routes = { "/posts/1" => "/posts/:id(.:format)", "/authors/1/posts/2" => "/authors/:author_id/posts/:id(.:format)" }
    # Rails 8 loads the routes on the first request, and two first requests at once race to do it.
    get "/posts/3"
    barrier = Concurrent::CyclicBarrier.new(routes.size)
    # Each action waits until every request has started its own, so each statement is sent
    # while the other request is open.
    Rendezvous.hook = -> { raise "the other request never arrived" unless barrier.wait(5) }
    threads = nil
    sent = DriverSpy.record do
      threads = routes.to_h do |path, route|
        thread = Thread.new do
          status, _headers, body = Rails.application.call(Rack::MockRequest.env_for(path))
          body.close
          status
        end
        [thread, route]
      end
      assert_equal [200, 200], threads.keys.map(&:value)
    end
    threads.each do |thread, route|
      statements = sent.select { |statement| statement.thread == thread && statement.sql.match?(POST_BY_ID) }
      assert_equal 1, statements.size, statements.inspect
      assert_title_of(read_tags(statements.first.sql), route)
    end
  ensure
    Rendezvous.hook = nil
  end

  # Active Record runs the query on a thread of its own pool, where no request is open.
  def test_a_query_loaded_asynchronously_sends_the_request_s_route
    by_author = '"posts"\."author_id" = \$1'
    Rendezvous.hook = lambda do
      deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + 5
      until DriverSpy.so_far.any? { |statement| statement.sql.match?(by_author) }
        raise "the query never ran" if Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline

        sleep 0.01
      end
    end
    sent = DriverSpy.record { get "/authors/1/titles" }
    assert_equal "x,z", response.body
    statement = sent.find { |each| each.sql.match?(by_author) }
    refute_equal Thread.current, statement.thread, "Active Record ran the query on its own pool"
    tags = read_tags(statement.sql)
    assert_equal({ "action" => "titles", "controller" => "posts", "method" => "GET", "route" => "/authors/:author_id/titles(.:format)" },
                 tags.slice("action", "controller", "method", "route"))
    assert_equal [REPORT, line_of(REPORT, "load_async")], call_site(tags["file"])
    assert_equal expected_func_name("Report.titles_later"), tags["func_name"]
  ensure
    Rendezvous.hook = nil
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
    line = __LINE__ - 1
    tags = read_tags(recorded("after_the_request"))
    assert_equal [], tags.keys & SqlcommenterRails::RequestTags::KEYS, tags.inspect
    assert_equal [File.expand_path(__FILE__), line], call_site(tags["file"])
    assert_equal expected_func_name("RequestKeysTest.test_a_statement_after_the_request_has_no_request_keys"), tags["func_name"]
  end

  def test_a_namespace_or_scope_is_part_of_the_route
    get "/admin/posts/2"
    assert_equal({ "action" => "show", "controller" => "posts", "method" => "GET", "route" => "/admin/posts/:id(.:format)" },
                 request_keys(read_tags(recorded(POST_BY_ID))))
    reset_statements
    get "/fr/posts/2"
    assert_title_of(read_tags(recorded(POST_BY_ID)), "/:locale/posts/:id(.:format)")
  end

  # The engine's router matches only the part of the path after the mount.
  def test_a_mounted_engine_s_route_starts_with_the_mount_s_pattern
    get "/blog/posts/2"
    assert_equal "y", response.body
    assert_equal({ "action" => "show", "controller" => "posts", "method" => "GET", "route" => "/blog/posts/:id(.:format)" },
                 request_keys(read_tags(recorded(POST_BY_ID))))
    reset_statements
    get "/en/journal/posts/2"
    assert_equal "/:locale/journal/posts/:id(.:format)", read_tags(recorded(POST_BY_ID))["route"]
  end

  def test_a_request_the_engine_does_not_route_sends_no_route
    sent = with_error_pages { DriverSpy.record { get "/blog/nothing/s3cret" } }
    assert_equal 404, response.status
    assert_equal({ "action" => "show", "controller" => "errors", "method" => "GET", "route" => "/404(.:format)" },
                 request_keys(read_tags(sent_once(sent, "error_page"))))
    sent.each { |statement| refute_match(/s3cret|blog/, statement.sql) }
  end

  def test_middleware_before_the_router_sends_the_method_and_no_route
    patch "/posts/2"
    assert_equal({ "method" => "PATCH" }, request_keys(read_tags(recorded("session_lookup"))))
    assert_equal({ "action" => "update", "controller" => "posts", "method" => "PATCH", "route" => "/posts/:id(.:format)" },
                 request_keys(read_tags(recorded(POST_BY_ID))))
  end

  def test_a_rack_app_mounted_in_the_routes_sends_the_method_and_no_route
    get "/rack/anything"
    assert_equal 200, response.status
    assert_equal({ "method" => "GET" }, request_keys(read_tags(recorded("mounted_rack_app"))))
  end

  def test_a_request_no_route_matches_sends_nothing_of_its_path_or_query_string
    sent = with_error_pages { DriverSpy.record { get "/reset-password/abc123?token=s3cret" } }
    assert_equal 404, response.status
    assert_equal({ "method" => "GET" }, request_keys(read_tags(sent_once(sent, "session_lookup"))))
    assert_equal({ "action" => "show", "controller" => "errors", "method" => "GET", "route" => "/404(.:format)" },
                 request_keys(read_tags(sent_once(sent, "error_page"))))
    sent.each { |statement| refute_match(/abc123|s3cret|reset-password/, statement.sql) }
  end

  # Rails 8.1 keeps the first pattern read in the request, and the error page is a second match.
  def test_the_error_page_after_an_action_raised_sends_the_error_page_s_route
    sent = with_error_pages { DriverSpy.record { get "/posts/999" } }
    assert_equal 404, response.status
    assert_equal "/posts/:id(.:format)", read_tags(sent_once(sent, POST_BY_ID))["route"]
    assert_equal({ "action" => "show", "controller" => "errors", "method" => "GET", "route" => "/404(.:format)" },
                 request_keys(read_tags(sent_once(sent, "error_page"))))
  end

  # The error page an app renders, through config.exceptions_app, instead of the exception the
  # other tests raise.
  def with_error_pages
    show_exceptions = Rails.application.env_config["action_dispatch.show_exceptions"]
    Rails.application.env_config["action_dispatch.show_exceptions"] = :all
    yield
  ensure
    Rails.application.env_config["action_dispatch.show_exceptions"] = show_exceptions
  end

  def sent_once(sent, pattern)
    matching = sent.select { |statement| statement.sql.match?(pattern) }
    assert_equal 1, matching.size, sent.map(&:sql).inspect
    matching.first.sql
  end

  def request_keys(tags)
    tags.slice(*SqlcommenterRails::RequestTags::KEYS)
  end

  def assert_title_of(tags, route)
    assert_equal({ "action" => "show", "controller" => "posts", "method" => "GET", "route" => route },
                 tags.slice("action", "controller", "method", "route"))
    assert_equal [REPORT, line_of(REPORT, "Post.find")], call_site(tags["file"])
    assert_equal expected_func_name("Report.title_of"), tags["func_name"]
  end
end
