# frozen_string_literal: true

# Middleware that queries on every request before the router has picked a route, as a session
# or API key lookup does.
class SessionLookup
  def initialize(app)
    @app = app
  end

  def call(env)
    ActiveRecord::Base.connection.select_value("SELECT now() AS session_lookup")
    @app.call(env)
  end
end
