# frozen_string_literal: true

module SqlcommenterRails
  # An entry in ActiveRecord.query_transformers, which Active Record runs on every statement
  # before it looks the statement up in its prepared statement pool. The tags are the same on
  # every call from one line within one route, so each call site prepares its statement once per
  # route.
  class Transformer
    # `query_logs` is ActiveRecord::QueryLogs when the app turned query log tags on. This
    # transformer then takes its place, so the app's tags and ours share one comment.
    def initialize(finder, query_logs: nil)
      @finder = finder
      @query_logs = query_logs
    end

    def call(sql, connection)
      body = sql.rstrip
      semicolon = body.end_with?(";")
      body = body.chomp(";").rstrip if semicolon
      # Only a comment at the very end counts: an optimizer hint elsewhere is not tags.
      return sql if body.end_with?("*/")

      found = @finder.find(Thread.to_enum(:each_caller_location))
      tagged =
        if @query_logs
          without_empty_values(body, SqlcommenterRails.with_caller(found) { @query_logs.call(body, connection) })
        else
          "#{body}#{Comment.serialize(SqlcommenterRails.tags(found, RequestTags.current))}"
        end
      # pg_stat_statements drops a comment that follows the `;`, so the `;` stays last.
      semicolon ? "#{tagged};" : tagged
    end

    private

    # Rails leaves out a query log tag whose value is nil but sends an empty one as `key=''`. In
    # the sqlcommenter format every value is URL-encoded, so `''` can only be an empty value.
    def without_empty_values(body, tagged)
      comment = tagged.delete_prefix(body)
      return tagged unless comment.match?(%r{\A /\*.*\*/\z}m)

      pairs = comment[3...-2].split(",").reject { |pair| pair.end_with?("=''") }
      pairs.empty? ? body : "#{body} /*#{pairs.join(",")}*/"
    end
  end
end
