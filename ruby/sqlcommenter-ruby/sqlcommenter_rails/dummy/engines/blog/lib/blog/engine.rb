# frozen_string_literal: true

# A mounted engine, whose router matches its own routes under the path it is mounted at.
module Blog
  class Engine < ::Rails::Engine
    isolate_namespace Blog
  end
end
