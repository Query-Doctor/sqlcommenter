package com.querydoctor.sqlcommenter.sourceindex;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class SourceIndexTest {
  @TempDir Path dir;

  private Path write(String relative, String content) throws IOException {
    Path file = dir.resolve(relative);
    Files.createDirectories(file.getParent());
    Files.writeString(file, content);
    return file;
  }

  @Test
  void findsTheNearestDirectoryHoldingGit() throws IOException {
    Files.createDirectories(dir.resolve("repo/.git"));
    Files.createDirectories(dir.resolve("repo/services/orders"));
    assertEquals(dir.resolve("repo"), SourceIndex.repositoryRoot(dir.resolve("repo/services/orders")));
  }

  @Test
  void acceptsAGitFileAsAWorktreeOrSubmoduleHasOne() throws IOException {
    write("repo/.git", "gitdir: /elsewhere/.git/worktrees/repo\n");
    Files.createDirectories(dir.resolve("repo/orders"));
    assertEquals(dir.resolve("repo"), SourceIndex.repositoryRoot(dir.resolve("repo/orders")));
  }

  @Test
  void findsNoRootWithoutGit() throws IOException {
    Files.createDirectories(dir.resolve("app"));
    assertNull(SourceIndex.repositoryRoot(dir.resolve("app")));
  }

  @Test
  void readsThePackageDeclaration() {
    assertEquals("com.acme.orders", SourceIndex.packageOf("/* package not.this; */\n// package nor.this;\npackage com.acme.orders;\nclass A {}"));
    assertEquals("com.acme", SourceIndex.packageOf("@file:JvmName(\"Util\")\n\npackage com.acme\n\nfun a() = 1"));
    assertEquals("", SourceIndex.packageOf("class Main {}"));
  }

  @Test
  void keysEachSourceFileByItsPackageAndFileName() throws IOException {
    Path root = dir.resolve("repo");
    write("repo/orders/src/main/java/com/acme/orders/OrderService.java", "package com.acme.orders;\nclass OrderService {}");
    // Kotlin does not tie a file's directory to its package.
    write("repo/orders/src/main/kotlin/util/Strings.kt", "package com.acme.util\nfun s() = 1");
    write("repo/orders/src/main/java/Main.java", "class Main {}");
    write("repo/orders/src/main/java/com/acme/notes.txt", "package com.acme;");

    Map<String, String> entries =
        SourceIndex.entries(
            root,
            List.of(root.resolve("orders/src/main/java"), root.resolve("orders/src/main/kotlin"), root.resolve("orders/src/absent")));

    assertEquals(
        Map.of(
            "com/acme/orders/OrderService.java", "orders/src/main/java/com/acme/orders/OrderService.java",
            "com/acme/util/Strings.kt", "orders/src/main/kotlin/util/Strings.kt",
            "Main.java", "orders/src/main/java/Main.java"),
        entries);
  }

  @Test
  void readsASourceFileThatIsNotUtf8() throws IOException {
    Path root = dir.resolve("repo");
    Path file = root.resolve("src/main/java/com/acme/Legacy.java");
    Files.createDirectories(file.getParent());
    Files.write(file, "// caf\u00e9\npackage com.acme;\nclass Legacy {}".getBytes(StandardCharsets.ISO_8859_1));
    assertEquals(
        Map.of("com/acme/Legacy.java", "src/main/java/com/acme/Legacy.java"),
        SourceIndex.entries(root, List.of(root.resolve("src/main/java"))));
  }

  @Test
  void writesSortedLinesWithNoTimestampSoTheJarIsReproducible() throws IOException {
    Path output = dir.resolve("classes");
    SourceIndex.write(output, Map.of("b/B.java", "x/b/B.java", "a/A.java", "x/a/A.java"));
    assertEquals(
        "a/A.java=x/a/A.java\nb/B.java=x/b/B.java\n",
        Files.readString(output.resolve(SourceIndex.RESOURCE), StandardCharsets.UTF_8));
  }

  @Test
  void runsFromTheCommandLineForGradle() throws IOException {
    write("repo/.git/HEAD", "ref: refs/heads/main\n");
    write("repo/app/src/main/java/com/acme/A.java", "package com.acme;\nclass A {}");
    Path output = dir.resolve("repo/app/build/sqlcommenter");

    SourceIndex.main(
        new String[] {
          dir.resolve("repo/app").toString(), output.toString(), dir.resolve("repo/app/src/main/java").toString()
        });

    assertEquals(
        "com/acme/A.java=app/src/main/java/com/acme/A.java\n",
        Files.readString(output.resolve(SourceIndex.RESOURCE), StandardCharsets.UTF_8));
  }
}
