# frozen_string_literal: true

module SqlcommenterRails
  # The request a statement was sent in. ActionController records the controller handling each
  # action in ActiveSupport::ExecutionContext, whether or not query log tags are on, and the
  # executor clears it when the request ends. Every value is the same for every request that
  # matches one route, so a call site still sends one statement text per route.
  module RequestTags
    KEYS = %w[action controller method route].freeze
    ENV_KEY = :sqlcommenter_rails_env

    # First in the app's middleware stack, so a statement sent before any controller runs (by
    # middleware, by a Rack app mounted in the routes, or for a request no route matches) still
    # carries the request's method.
    class Middleware
      def initialize(app)
        @app = app
      end

      def call(env)
        previous = ActiveSupport::IsolatedExecutionState[ENV_KEY]
        ActiveSupport::IsolatedExecutionState[ENV_KEY] = env
        @app.call(env)
      ensure
        ActiveSupport::IsolatedExecutionState[ENV_KEY] = previous
      end
    end

    module_function

    def current
      from(ActiveSupport::ExecutionContext.to_h)
    end

    # `context` is an ExecutionContext hash; `env` the Rack env of the request in progress, nil
    # outside one. Outside a controller action there is no route, controller or action.
    def from(context, env = ActiveSupport::IsolatedExecutionState[ENV_KEY])
      controller = context[:controller]
      return method_of(env) unless controller.respond_to?(:request)

      request = controller.request
      {
        "action" => controller.action_name,
        # Rails' own `controller` query log tag: `posts` for Admin::PostsController.
        "controller" => controller.controller_name,
        # After a `_method` override. A HEAD request stays HEAD, though the GET route serves it.
        "method" => request&.request_method,
        # The matched route's pattern, `/posts/:id(.:format)`; nil when no route matched.
        "route" => request && route_of(request),
      }
    end

    # With the pattern of each engine mount the request went through in front:
    # `/blog/posts/:id(.:format)`.
    def route_of(request)
      pattern = matched_pattern(request.env)
      pattern && "#{request.get_header(EngineMount::ENV_KEY)}#{pattern}"
    end

    # The pattern of the route a router matched last for `env`. Rails 8.1 records the route and
    # computes route_uri_pattern from it on first read, then keeps that pattern for the rest of the
    # request: an error page that config.exceptions_app renders after an action raised would get
    # the action's route. Rails 7.2 and 8.0 record only the pattern, and replace it on each match.
    def matched_pattern(env)
      route = env["action_dispatch.route"]
      route ? route.path.spec.to_s : env["action_dispatch.route_uri_pattern"]
    end

    # Read when the statement is sent, so after Rack::MethodOverride has run, as a controller's
    # request_method is. A method Rails does not know is left out: a client could otherwise give
    # each statement a text of its own.
    def method_of(env)
      method = env&.fetch("REQUEST_METHOD", nil)
      ActionDispatch::Request::HTTP_METHOD_LOOKUP.key?(method) ? { "method" => method } : {}
    end
  end
end
