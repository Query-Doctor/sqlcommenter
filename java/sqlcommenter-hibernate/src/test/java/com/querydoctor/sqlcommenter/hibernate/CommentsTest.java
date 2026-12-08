package com.querydoctor.sqlcommenter.hibernate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class CommentsTest {
  @Test
  void serializesSortedEncodedPairsLikeTheNodePackages() {
    String comment =
        Comments.serialize(
            List.of(
                Map.entry("func_name", "OrderService.list"),
                Map.entry("file", "com/acme/OrderService.java:42"),
                Map.entry("db_driver", "hibernate")));
    assertEquals(
        "/*db_driver='hibernate',file='com%2Facme%2FOrderService.java%3A42',"
            + "func_name='OrderService.list'*/",
        comment);
  }

  @Test
  void encodesLikeEncodeUriComponent() {
    // encodeURIComponent leaves A-Z a-z 0-9 - _ . ! ~ * ' ( ) alone and encodes UTF-8 bytes.
    assertEquals("a-_.!~*'()%20%2B%25%2C%3D%C3%A9", Comments.encodeUriComponent("a-_.!~*'() +%,=é"));
  }

  @Test
  void escapesASingleQuoteAfterEncoding() {
    assertEquals("/*k='it\\'s'*/", Comments.serialize(List.of(Map.entry("k", "it's"))));
  }

  @Test
  void serializesNoTagsAsNothing() {
    assertEquals("", Comments.serialize(List.of()));
  }

  // SPEC.md section 2: a key with no value is left out, never sent as ''.
  @Test
  void leavesOutAnEmptyValue() {
    assertEquals(
        "/*method='GET'*/",
        Comments.serialize(List.of(Map.entry("route", ""), Map.entry("method", "GET"))));
    assertEquals("", Comments.serialize(List.of(Map.entry("route", ""))));
  }

  @Test
  void keepsATrailingSemicolonLast() {
    assertEquals("select 1/*k='v'*/;", Comments.append("select 1 ;  ", "/*k='v'*/"));
  }

  @Test
  void appendsToAStatementWithoutASemicolon() {
    assertEquals("select 1/*k='v'*/", Comments.append("select 1", "/*k='v'*/"));
  }

  @Test
  void onlyATrailingCommentCountsAsTags() {
    assertTrue(Comments.alreadyHasTrailingComment("select 1 /*x*/"));
    assertTrue(Comments.alreadyHasTrailingComment("select 1 /*x*/ ;"));
    assertFalse(Comments.alreadyHasTrailingComment("select /*+ IndexScan(t) */ 1"));
    assertFalse(Comments.alreadyHasTrailingComment("select '*/' as x, 1"));
  }
}
