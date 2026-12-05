# frozen_string_literal: true

# Lets a test pause a request at a known point, to hold two requests open at once.
class Rendezvous
  class << self
    attr_accessor :hook

    def wait
      hook&.call
    end
  end
end
