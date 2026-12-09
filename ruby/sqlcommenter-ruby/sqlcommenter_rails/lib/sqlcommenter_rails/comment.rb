# frozen_string_literal: true

module SqlcommenterRails
  # SQLCommenter serialization, byte for byte the same as the Node packages in this repository.
  module Comment
    # Everything encodeURIComponent escapes.
    RESERVED = %r{[^A-Za-z0-9\-_.!~*'()]}n

    module_function

    # `tags` maps keys to values; a nil or empty value is left out.
    def serialize(tags)
      pairs = tags.filter_map { |key, value| "#{encode(key)}='#{encode(value)}'" unless value.nil? || value.to_s.empty? }
      return "" if pairs.empty?

      "/*#{pairs.sort.join(",")}*/"
    end

    def encode(text)
      encoded = text.to_s.b.gsub(RESERVED) { |byte| format("%%%02X", byte.ord) }
      # The spec encodes first, then escapes `'` so the value can sit in single quotes.
      encoded.gsub("'") { "\\'" }.force_encoding(Encoding::US_ASCII)
    end
  end
end
