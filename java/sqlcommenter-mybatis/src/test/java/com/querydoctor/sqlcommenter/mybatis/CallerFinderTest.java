package com.querydoctor.sqlcommenter.mybatis;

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
    return CallerFinder.find(Stream.of(frames), frame -> "");
  }

  @Test
  void skipsMyBatisSpringTheJdkAndProxies() {
    Optional<Caller> caller =
        find(
            new Frame("com.querydoctor.sqlcommenter.mybatis.CallerFinder", "find", "CallerFinder.java", 70),
            new Frame("com.querydoctor.sqlcommenter.mybatis.SqlCommenterInterceptor", "intercept", "SqlCommenterInterceptor.java", 30),
            new Frame("org.apache.ibatis.plugin.Plugin", "invoke", "Plugin.java", 59),
            new Frame("jdk.proxy2.$Proxy14", "prepare", null, -1),
            new Frame("org.apache.ibatis.executor.SimpleExecutor", "prepareStatement", "SimpleExecutor.java", 88),
            new Frame("org.apache.ibatis.session.defaults.DefaultSqlSession", "selectList", "DefaultSqlSession.java", 154),
            new Frame("org.mybatis.spring.SqlSessionTemplate$SqlSessionInterceptor", "invoke", "SqlSessionTemplate.java", 333),
            new Frame("com.sun.proxy.$Proxy30", "selectOne", null, -1),
            new Frame("org.apache.ibatis.binding.MapperProxy", "invoke", "MapperProxy.java", 86),
            new Frame("jdk.proxy3.$Proxy31", "findById", null, -1),
            new Frame("com.baomidou.mybatisplus.core.override.MybatisMapperProxy", "invoke", "MybatisMapperProxy.java", 1),
            new Frame("com.github.pagehelper.PageInterceptor", "intercept", "PageInterceptor.java", 1),
            new Frame("org.springframework.aop.framework.ReflectiveMethodInvocation", "proceed", "ReflectiveMethodInvocation.java", 1),
            new Frame("com.acme.OrderService$$SpringCGLIB$$0", "list", null, -1),
            new Frame("java.lang.reflect.Method", "invoke", "Method.java", 1),
            new Frame("com.acme.orders.OrderService", "list", "OrderService.java", 42),
            new Frame("com.acme.orders.OrderController", "index", "OrderController.java", 12));
    assertEquals(Optional.of(new Caller("com/acme/orders/OrderService.java:42", "OrderService.list")), caller);
  }

  @Test
  void skipsALazyLoadingProxy() {
    Optional<Caller> caller =
        find(
            new Frame("org.apache.ibatis.executor.loader.ResultLoaderMap$LoadPair", "load", "ResultLoaderMap.java", 1),
            new Frame("org.apache.ibatis.executor.loader.javassist.JavassistProxyFactory$EnhancedResultObjectProxyImpl", "invoke", "JavassistProxyFactory.java", 1),
            new Frame("com.acme.Purchase_$$_jvst5a1_0", "getCustomer", null, -1),
            new Frame("com.acme.orders.OrderService", "list", "OrderService.java", 43));
    assertEquals(Optional.of(new Caller("com/acme/orders/OrderService.java:43", "OrderService.list")), caller);
  }

  @Test
  void findsNothingWithoutAnAppFrame() {
    assertEquals(
        Optional.empty(),
        find(new Frame("org.apache.ibatis.Foo", "bar", "Foo.java", 1), new Frame("java.lang.Thread", "run", "Thread.java", 1)));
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
  void prefixesTheSourceSetWhenTheClassComesFromABuildDirectory() {
    assertEquals("src/main/java/", CallerFinder.sourceRoot("file:/w/app/target/classes/", "A.java"));
    assertEquals("src/test/java/", CallerFinder.sourceRoot("file:/w/app/target/test-classes/", "ATest.java"));
    assertEquals("src/main/java/", CallerFinder.sourceRoot("file:/w/app/build/classes/java/main/", "A.java"));
    assertEquals("src/test/kotlin/", CallerFinder.sourceRoot("file:/w/app/build/classes/kotlin/test/", "ATest.kt"));
    assertEquals("src/integrationTest/java/", CallerFinder.sourceRoot("file:/w/app/build/classes/java/integrationTest/", "A.java"));
    assertEquals("", CallerFinder.sourceRoot("file:/srv/app/app.jar", "A.java"));
    assertEquals("", CallerFinder.sourceRoot("jar:nested:/srv/app.jar/!BOOT-INF/classes/!/", "A.java"));
    assertEquals("", CallerFinder.sourceRoot(null, "A.java"));
  }

  @Test
  void classifiesAppClasses() {
    assertTrue(CallerFinder.isAppClass("com.acme.Service"));
    assertTrue(CallerFinder.isAppClass("org.mybatisfan.Service"));
    assertTrue(CallerFinder.isAppClass("com.querydoctor.sqlcommenter.mybatis.PostgresEndToEndTest"));
    assertFalse(CallerFinder.isAppClass("org.apache.ibatis.session.SqlSession"));
    assertFalse(CallerFinder.isAppClass("org.mybatis.spring.SqlSessionTemplate"));
    assertFalse(CallerFinder.isAppClass("com.zaxxer.hikari.pool.HikariProxyConnection"));
    assertFalse(CallerFinder.isAppClass("kotlin.collections.CollectionsKt"));
  }
}
