# frozen_string_literal: true

# Lets a test pause a request at a known point: to hold two requests open at once, or to let a
# query scheduled with load_async run before the action reads it.
class Rendezvous
  class << self
    attr_accessor :hook

    def wait
      hook&.call
    end
  end
end
