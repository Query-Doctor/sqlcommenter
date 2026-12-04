package com.querydoctor.sqlcommenter.hibernate;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class SqlCommenterStatementInspectorTest {
  final SqlCommenterStatementInspector inspector = new SqlCommenterStatementInspector();

  @Test
  void tagsAStatementWithItsCaller() {
    int line = StackWalker.getInstance().walk(s -> s.findFirst()).orElseThrow().getLineNumber() + 1;
    String sql = inspector.inspect("select 1;");
    assertEquals(
        "select 1/*db_driver='hibernate',"
            + "file='src%2Ftest%2Fjava%2Fcom%2Fquerydoctor%2Fsqlcommenter%2Fhibernate%2FSqlCommenterStatementInspectorTest.java%3A"
            + line
            + "',func_name='SqlCommenterStatementInspectorTest.tagsAStatementWithItsCaller'*/;",
        sql);
  }

  @Test
  void leavesAStatementThatAlreadyEndsInACommentAlone() {
    assertEquals("select 1 /*app='x'*/", inspector.inspect("select 1 /*app='x'*/"));
  }
}
