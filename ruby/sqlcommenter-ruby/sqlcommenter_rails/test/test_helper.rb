# frozen_string_literal: true

require "minitest/autorun"
require "sqlcommenter_rails"

# A stand-in for Thread::Backtrace::Location: the finder reads only these three.
FakeLocation = Struct.new(:absolute_path, :lineno, :label) do
  def path
    absolute_path
  end
end
