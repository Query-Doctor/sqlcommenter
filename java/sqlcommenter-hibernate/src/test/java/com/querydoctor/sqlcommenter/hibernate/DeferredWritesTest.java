package com.querydoctor.sqlcommenter.hibernate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Optional;
import org.junit.jupiter.api.Test;

class DeferredWritesTest {
  @Test
  void aSiteLeftByAFailedWriteNeverTagsALaterStatement() {
    DeferredWrites.EXECUTING.set(new Caller("com/acme/Other.java:1", "Other.save"));

    String sql = new SqlCommenterStatementInspector().inspect("select 1");

    assertTrue(sql.contains("func_name='DeferredWritesTest.aSiteLeftByAFailedWriteNeverTagsALaterStatement'"), sql);
    assertNull(DeferredWrites.EXECUTING.get());
    assertEquals(Optional.empty(), DeferredWrites.current());
  }
}
