# frozen_string_literal: true

module SqlcommenterRails
  # The request a statement was sent in. ActionController records the controller handling each
  # action in ActiveSupport::ExecutionContext, whether or not query log tags are on, and the
  # executor clears it when the request ends. Every value is the same for every request that
  # matches one route, so a call site still sends one statement text per route.
  module RequestTags
    KEYS = %w[action controller method route].freeze

    module_function

    def current
      from(ActiveSupport::ExecutionContext.to_h)
    end

    # `context` is an ExecutionContext hash. Outside a controller action it holds no controller,
    # and there are no request keys.
    def from(context)
      controller = context[:controller]
      return {} unless controller.respond_to?(:request)

      request = controller.request
      {
        "action" => controller.action_name,
        # Rails' own `controller` query log tag: `posts` for Admin::PostsController.
        "controller" => controller.controller_name,
        # After a `_method` override. A HEAD request stays HEAD, though the GET route serves it.
        "method" => request&.request_method,
        # The matched route's pattern, `/posts/:id(.:format)`; nil when no route matched.
        "route" => request&.route_uri_pattern,
      }
    end
  end
end
