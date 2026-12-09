# frozen_string_literal: true

module SqlcommenterRails
  # Prepended to Rails::Engine#call, which a router calls for an engine mounted in its routes. The
  # route the router matched is then the mount, and the engine's own router replaces it, so the
  # mount's pattern is kept for the request keys until the engine returns.
  module EngineMount
    ENV_KEY = "sqlcommenter_rails.mount"

    def call(env)
      mount = RequestTags.matched_pattern(env)
      # The app itself, or an engine called by something other than a router.
      return super if mount.nil?

      outer = env[ENV_KEY]
      env[ENV_KEY] = "#{outer}#{mount.chomp("/")}"
      begin
        super
      ensure
        env[ENV_KEY] = outer
      end
    end
  end
end
