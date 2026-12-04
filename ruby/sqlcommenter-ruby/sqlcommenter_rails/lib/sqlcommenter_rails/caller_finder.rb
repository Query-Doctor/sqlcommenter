# frozen_string_literal: true

module SqlcommenterRails
  # `file` is the absolute `path:line`; Ruby's backtrace locations carry no column.
  # `func_name` is nil where there is no method to name.
  Caller = Struct.new(:file, :func_name)

  # Finds the application code that issued a statement.
  class CallerFinder
    # These only boot the app. When one is the nearest frame, the framework issued the
    # query itself (schema loading at boot, a rake task's setup), so nothing in the app did,
    # and naming the script would point every such query at one line.
    ENTRY_SCRIPTS = %r{\A(?:bin/|Rakefile\z|config\.ru\z|config/(?:boot|environment)\.rb\z)}

    # Action View compiles each template into a method named after its path plus two numbers
    # that change between processes; the `file` tag already names the template.
    COMPILED_TEMPLATE = /\A_\w+_{2,3}\d+_\d+\z/

    def initialize(root:, library_dirs:)
      @root = File.join(root, "")
      @library_dirs = library_dirs.map { |dir| File.join(dir, "") }
      @app_paths = {}
    end

    # `locations` is any enumerable of Thread::Backtrace::Location, nearest frame first.
    def find(locations)
      locations.each do |location|
        path = location.absolute_path || location.path
        next unless app_path?(path)

        return Caller.new("#{path}:#{location.lineno}", self.class.func_name(location.label))
      end
      nil
    end

    # Ruby 3.4 labels name the owner (`Report#titles`, `Report.titles`); earlier ones give
    # only the method (`titles`), which is passed through as it is.
    def self.func_name(label)
      return nil if label.nil?

      # A block, rescue or ensure clause is named after the method that holds it.
      label = label.sub(/\A(?:block (?:\(\d+ levels\) )?in |rescue in |ensure in )+/, "")
      # `<top (required)>`, `<main>`, `<class:…>`: nothing to search for.
      return nil if label.start_with?("<")

      owner, separator, method = label.rpartition(/[#.]/)
      return nil if method.match?(COMPILED_TEMPLATE)
      return label if separator.empty?
      # `#<Class:0x…>`: an anonymous class has no name to give.
      return nil if owner.empty? || owner.start_with?("#<")

      "#{owner.split("::").last}.#{method}"
    end

    private

    def app_path?(path)
      return false if path.nil?

      @app_paths.fetch(path) { @app_paths[path] = classify(path) }
    end

    def classify(path)
      # `<internal:kernel>`, `(eval at …)` and the like are not files.
      return false unless path.start_with?("/") || path.match?(%r{\A[A-Za-z]:[/\\]})
      return false if @library_dirs.any? { |dir| path.start_with?(dir) }

      relative = relative(path)
      !relative.match?(ENTRY_SCRIPTS) && !relative.start_with?("vendor/")
    end

    # Only to recognize the boot scripts and vendor/; the tag keeps the absolute path.
    def relative(path)
      path.start_with?(@root) ? path.delete_prefix(@root) : path
    end
  end
end
