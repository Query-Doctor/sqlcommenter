package com.querydoctor.sqlcommenter.hibernate;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** SQLCommenter serialization, byte for byte the same as the Node packages in this repo. */
final class Comments {
  private Comments() {}

  private static final char[] HEX = "0123456789ABCDEF".toCharArray();

  /** JavaScript's encodeURIComponent: URLEncoder differs on space, `*` and `~`. */
  static String encodeUriComponent(String text) {
    StringBuilder out = new StringBuilder(text.length());
    for (byte b : text.getBytes(StandardCharsets.UTF_8)) {
      int c = b & 0xFF;
      if ((c >= 'a' && c <= 'z')
          || (c >= 'A' && c <= 'Z')
          || (c >= '0' && c <= '9')
          || "-_.!~*'()".indexOf(c) >= 0) {
        out.append((char) c);
      } else {
        out.append('%').append(HEX[c >> 4]).append(HEX[c & 0xF]);
      }
    }
    return out.toString();
  }

  // The spec encodes first, then escapes `'` so the value can sit in single quotes.
  private static String encode(String text) {
    return encodeUriComponent(text).replace("'", "\\'");
  }

  /** A tag with an empty value is left out, and no tags at all give no comment. */
  static String serialize(List<Map.Entry<String, String>> tags) {
    List<String> pairs = new ArrayList<>(tags.size());
    for (Map.Entry<String, String> tag : tags) {
      if (tag.getValue().isEmpty()) continue;
      pairs.add(encode(tag.getKey()) + "='" + encode(tag.getValue()) + "'");
    }
    if (pairs.isEmpty()) return "";
    pairs.sort(null);
    return "/*" + String.join(",", pairs) + "*/";
  }

  /** Only a comment at the very end counts: an optimizer hint elsewhere is not our tags. */
  static boolean alreadyHasTrailingComment(String sql) {
    String end = sql.stripTrailing();
    if (end.endsWith(";")) end = end.substring(0, end.length() - 1).stripTrailing();
    return end.endsWith("*/");
  }

  /** Keeps a trailing `;` last: pg_stat_statements drops a comment that follows it. */
  static String append(String sql, String comment) {
    String end = sql.stripTrailing();
    if (!end.endsWith(";")) return sql + comment;
    return end.substring(0, end.length() - 1).stripTrailing() + comment + ";";
  }
}
