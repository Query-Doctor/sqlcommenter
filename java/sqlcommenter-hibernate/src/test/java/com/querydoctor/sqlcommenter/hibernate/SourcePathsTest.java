package com.querydoctor.sqlcommenter.hibernate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.io.IOException;
import java.io.StringReader;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class SourcePathsTest {
  @TempDir Path dir;

  /** A file of this module, as SourcePaths finds it from target/classes or target/test-classes. */
  static String moduleFile(String relative) {
    return slashes(Path.of(System.getProperty("basedir", "")).toAbsolutePath().resolve(relative));
  }

  private Path touch(String relative) throws IOException {
    Path file = dir.resolve(relative);
    Files.createDirectories(file.getParent());
    Files.writeString(file, "");
    return file;
  }

  private static String slashes(Path path) {
    return path.toString().replace('\\', '/');
  }

  @Test
  void keysAClassByItsPackageDirectoryAndSourceFile() {
    assertEquals("com/acme/orders/OrderService.java", SourcePaths.key("com.acme.orders.OrderService$Inner", "OrderService.java"));
    assertEquals("Main.java", SourcePaths.key("Main", "Main.java"));
  }

  @Test
  void findsTheSourceFileOfAMavenBuildDirectory() throws IOException {
    Path main = touch("app/src/main/java/com/acme/A.java");
    Path test = touch("app/src/test/java/com/acme/ATest.java");
    assertEquals(slashes(main), SourcePaths.fromBuildDirectory(dir.resolve("app/target/classes"), "com/acme/A.java", "A.java"));
    assertEquals(slashes(test), SourcePaths.fromBuildDirectory(dir.resolve("app/target/test-classes"), "com/acme/ATest.java", "ATest.java"));
  }

  @Test
  void findsTheSourceFileOfAGradleBuildDirectory() throws IOException {
    Path kotlin = touch("app/src/test/kotlin/com/acme/ATest.kt");
    Path custom = touch("app/src/integrationTest/java/com/acme/B.java");
    assertEquals(slashes(kotlin), SourcePaths.fromBuildDirectory(dir.resolve("app/build/classes/kotlin/test"), "com/acme/ATest.kt", "ATest.kt"));
    assertEquals(slashes(custom), SourcePaths.fromBuildDirectory(dir.resolve("app/build/classes/java/integrationTest"), "com/acme/B.java", "B.java"));
  }

  @Test
  void findsAKotlinFileKeptUnderTheJavaDirectory() throws IOException {
    Path mixed = touch("app/src/main/java/com/acme/C.kt");
    assertEquals(slashes(mixed), SourcePaths.fromBuildDirectory(dir.resolve("app/target/classes"), "com/acme/C.kt", "C.kt"));
  }

  @Test
  void sendsNoPathItCannotFindOnDisk() throws IOException {
    touch("app/src/main/java/com/acme/A.java");
    assertNull(SourcePaths.fromBuildDirectory(dir.resolve("app/target/classes"), "com/acme/Missing.java", "Missing.java"));
    assertNull(SourcePaths.fromBuildDirectory(dir.resolve("srv/app.jar"), "com/acme/A.java", "A.java"));
    assertNull(SourcePaths.fromBuildDirectory(dir.resolve("app/out/production"), "com/acme/A.java", "A.java"));
    assertNull(SourcePaths.fromBuildDirectory(null, "com/acme/A.java", "A.java"));
  }

  @Test
  void readsAnIndexLineByLineAndKeepsTheFirstEntryForAKey() throws IOException {
    Map<String, String> index = new HashMap<>();
    SourcePaths.read(new StringReader("com/acme/A.java=orders/src/main/java/com/acme/A.java\n\nbroken\n"), index);
    SourcePaths.read(new StringReader("com/acme/A.java=other/A.java\ncom/acme/B.kt=src/main/kotlin/B=.kt\n"), index);
    assertEquals(Map.of("com/acme/A.java", "orders/src/main/java/com/acme/A.java", "com/acme/B.kt", "src/main/kotlin/B=.kt"), index);
  }

  @Test
  void mergesTheIndexOfEveryJarOnTheClassPath() throws IOException {
    Path one = touch("one/" + SourcePaths.INDEX);
    Files.writeString(one, "com/acme/A.java=orders/src/main/java/com/acme/A.java\n");
    Path two = touch("two/" + SourcePaths.INDEX);
    Files.writeString(two, "com/acme/B.java=billing/src/main/java/com/acme/B.java\n");
    try (URLClassLoader loader =
        new URLClassLoader(new URL[] {dir.resolve("one").toUri().toURL(), dir.resolve("two").toUri().toURL()}, null)) {
      assertEquals(
          Map.of(
              "com/acme/A.java", "orders/src/main/java/com/acme/A.java",
              "com/acme/B.java", "billing/src/main/java/com/acme/B.java"),
          SourcePaths.load(loader));
    }
  }

  @Test
  void resolvesThisTestClassToItsSourceFile() {
    // Surefire runs this class from target/test-classes, so the path is the real file.
    assertEquals(
        moduleFile("src/test/java/com/querydoctor/sqlcommenter/hibernate/SourcePathsTest.java"),
        SourcePaths.of(SourcePathsTest.class, "SourcePathsTest.java"));
  }

  @Test
  void resolvesNothingForAJdkClass() {
    assertNull(SourcePaths.of(String.class, "String.java"));
  }
}
