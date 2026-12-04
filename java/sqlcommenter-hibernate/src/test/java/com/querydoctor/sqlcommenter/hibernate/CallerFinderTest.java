package com.querydoctor.sqlcommenter.hibernate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.invoke.MethodType;
import java.util.Optional;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;

class CallerFinderTest {
  /** A stack frame with only what the finder reads. */
  record Frame(String getClassName, String getMethodName, String getFileName, int getLineNumber)
      implements StackWalker.StackFrame {
    @Override
    public Class<?> getDeclaringClass() {
      throw new UnsupportedOperationException();
    }

    @Override
    public int getByteCodeIndex() {
      return 0;
    }

    @Override
    public boolean isNativeMethod() {
      return false;
    }

    @Override
    public StackTraceElement toStackTraceElement() {
      return new StackTraceElement(getClassName, getMethodName, getFileName, getLineNumber);
    }

    @Override
    public MethodType getMethodType() {
      throw new UnsupportedOperationException();
    }

    @Override
    public String getDescriptor() {
      throw new UnsupportedOperationException();
    }
  }

  private static Optional<Caller> find(Frame... frames) {
    return CallerFinder.find(Stream.of(frames), frame -> SourcePaths.key(frame.getClassName(), frame.getFileName()));
  }

  @Test
  void skipsTheOrmTheDriverTheJdkAndProxies() {
    Optional<Caller> caller =
        find(
            new Frame("com.querydoctor.sqlcommenter.hibernate.SqlCommenterStatementInspector", "inspect", "SqlCommenterStatementInspector.java", 30),
            new Frame("org.hibernate.engine.jdbc.internal.StatementPreparerImpl", "prepareStatement", "StatementPreparerImpl.java", 80),
            new Frame("org.postgresql.jdbc.PgConnection", "prepareStatement", "PgConnection.java", 1),
            new Frame("com.zaxxer.hikari.pool.ProxyConnection", "prepareStatement", "ProxyConnection.java", 1),
            new Frame("jdk.proxy2.$Proxy45", "findByStatus", null, -1),
            new Frame("org.springframework.data.jpa.repository.support.SimpleJpaRepository", "findAll", "SimpleJpaRepository.java", 1),
            new Frame("com.acme.Customer$HibernateProxy$Ab12Cd", "getName", null, -1),
            new Frame("com.acme.OrderService$$SpringCGLIB$$0", "list", null, -1),
            new Frame("java.base.Thread", "run", "Thread.java", 1),
            new Frame("com.acme.orders.OrderService", "list", "OrderService.java", 42),
            new Frame("com.acme.orders.OrderController", "index", "OrderController.java", 12));
    assertEquals(Optional.of(new Caller("com/acme/orders/OrderService.java:42", "OrderService.list")), caller);
  }

  @Test
  void findsNothingWithoutAnAppFrame() {
    assertEquals(
        Optional.empty(),
        find(new Frame("org.hibernate.Foo", "bar", "Foo.java", 1), new Frame("java.lang.Thread", "run", "Thread.java", 1)));
  }

  @Test
  void skipsAFrameWithNoSourceLine() {
    Optional<Caller> caller =
        find(new Frame("com.acme.Generated", "run", null, -1), new Frame("com.acme.Service", "run", "Service.java", 7));
    assertEquals(Optional.of(new Caller("com/acme/Service.java:7", "Service.run")), caller);
  }

  @Test
  void namesALambdaAfterItsEnclosingMethodAndANestedClassWithADot() {
    assertEquals(
        Optional.of(new Caller("com/acme/Service.java:9", "Service.Inner.load")),
        find(new Frame("com.acme.Service$Inner", "lambda$load$0", "Service.java", 9)));
    assertEquals(
        Optional.of(new Caller("com/acme/Service.java:9", "Service.run")),
        find(new Frame("com.acme.Service$1", "run", "Service.java", 9)));
  }

  @Test
  void sendsTheMethodWithoutAFileWhenThePathIsUnknown() {
    assertEquals(
        Optional.of(new Caller(null, "Service.run")),
        CallerFinder.find(Stream.of(new Frame("com.acme.Service", "run", "Service.java", 7)), frame -> null));
  }

  @Test
  void classifiesAppClasses() {
    assertTrue(CallerFinder.isAppClass("com.acme.Service"));
    assertTrue(CallerFinder.isAppClass("org.hibernatefan.Service"));
    assertFalse(CallerFinder.isAppClass("org.hibernate.Session"));
    assertFalse(CallerFinder.isAppClass("jakarta.persistence.EntityManager"));
    assertFalse(CallerFinder.isAppClass("kotlin.collections.CollectionsKt"));
  }
}
