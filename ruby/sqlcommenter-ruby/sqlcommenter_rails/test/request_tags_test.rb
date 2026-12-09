# frozen_string_literal: true

require_relative "test_helper"

class RequestTagsTest < Minitest::Test
  # Rails 7.2 and 8.0's request, which records only the matched route's pattern, outside an engine.
  FakeRequest = Struct.new(:route_uri_pattern, :request_method) do
    def env
      { "action_dispatch.route_uri_pattern" => route_uri_pattern }
    end

    def get_header(name)
      env[name]
    end
  end
  FakeController = Struct.new(:controller_name, :action_name, :request)

  def tags(context, env = nil)
    SqlcommenterRails::RequestTags.from(context, env)
  end

  def test_names_the_controller_action_route_pattern_and_method
    controller = FakeController.new("posts", "show", FakeRequest.new("/posts/:id(.:format)", "GET"))
    assert_equal({ "action" => "show", "controller" => "posts", "method" => "GET", "route" => "/posts/:id(.:format)" },
                 tags(controller: controller))
  end

  def test_a_request_no_route_matched_has_no_route
    controller = FakeController.new("posts", "show", FakeRequest.new(nil, "PATCH"))
    assert_equal({ "action" => "show", "controller" => "posts", "method" => "PATCH", "route" => nil }, tags(controller: controller))
  end

  def test_outside_a_request_there_are_no_request_keys
    assert_equal({}, tags({}))
    assert_equal({}, tags(job: Object.new))
  end

  def test_in_a_request_before_any_controller_there_is_only_the_method
    assert_equal({ "method" => "DELETE" }, tags({}, { "REQUEST_METHOD" => "DELETE", "PATH_INFO" => "/x/1" }))
  end

  def test_a_method_rails_does_not_know_is_left_out
    assert_equal({}, tags({}, { "REQUEST_METHOD" => "FROBNICATE" }))
    assert_equal({}, tags({}, {}))
  end

  def test_the_tags_of_a_statement_include_the_request_keys
    controller = FakeController.new("posts", "show", FakeRequest.new("/posts/:id(.:format)", "GET"))
    found = SqlcommenterRails::Caller.new("/srv/app/x.rb:1", "X.y")
    comment = SqlcommenterRails::Comment.serialize(SqlcommenterRails.tags(found, tags(controller: controller)))
    assert_equal "/*action='show',controller='posts',db_driver='activerecord',file='%2Fsrv%2Fapp%2Fx.rb%3A1'," \
                 "func_name='X.y',method='GET',route='%2Fposts%2F%3Aid(.%3Aformat)'*/", comment
  end
end
