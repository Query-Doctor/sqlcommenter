package com.querydoctor.sqlcommenter.sourceindex;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * Writes the source index that sqlcommenter-hibernate and sqlcommenter-mybatis read from a jar.
 *
 * <p>A stack frame names a class and its source file, but not the file's directory. The index maps
 * what a frame does give, the package directory plus the file name ({@code com/acme/Order.java}),
 * to the file's path from the repository root ({@code orders/src/main/java/com/acme/Order.java}).
 * It is written to {@value #RESOURCE} in the class output directory, so the jar carries it.
 */
public final class SourceIndex {
  private SourceIndex() {}

  /** The resource both packages read; one {@code key=path} line per source file, sorted. */
  public static final String RESOURCE = "META-INF/sqlcommenter/source-index.txt";

  private static final String IDENTIFIER = "[\\p{L}_$][\\p{L}\\p{N}_$]*";
  private static final Pattern PACKAGE =
      Pattern.compile(
          "^\\s*package\\s+(" + IDENTIFIER + "(?:\\s*\\.\\s*" + IDENTIFIER + ")*)",
          Pattern.MULTILINE);
  private static final Pattern COMMENTS = Pattern.compile("/\\*.*?\\*/|//[^\\n]*", Pattern.DOTALL);

  /**
   * The nearest directory at or above {@code module} that holds {@code .git}, or null. A worktree
   * or submodule has a {@code .git} file rather than a directory, so either counts.
   */
  public static Path repositoryRoot(Path module) {
    for (Path dir = module.toAbsolutePath().normalize(); dir != null; dir = dir.getParent()) {
      if (Files.exists(dir.resolve(".git"))) return dir;
    }
    return null;
  }

  /** The package a Java or Kotlin source file declares, or "" for the default package. */
  static String packageOf(String source) {
    Matcher matcher = PACKAGE.matcher(COMMENTS.matcher(source).replaceAll(""));
    return matcher.find() ? matcher.group(1).replaceAll("\\s", "") : "";
  }

  /**
   * One entry per {@code .java} and {@code .kt} file under {@code sourceRoots}; a root that does
   * not exist is skipped. The key is read from the file's package declaration rather than its
   * directory, since Kotlin lets the two differ. When two files share a key, the first root wins.
   */
  public static Map<String, String> entries(Path root, List<Path> sourceRoots) throws IOException {
    Path base = root.toAbsolutePath().normalize();
    Map<String, String> entries = new TreeMap<>();
    for (Path sourceRoot : sourceRoots) {
      if (!Files.isDirectory(sourceRoot)) continue;
      List<Path> files = new ArrayList<>();
      try (Stream<Path> walk = Files.walk(sourceRoot)) {
        walk.filter(Files::isRegularFile)
            .filter(f -> f.toString().endsWith(".java") || f.toString().endsWith(".kt"))
            .sorted()
            .forEach(files::add);
      }
      for (Path file : files) {
        // Not Files.readString, which throws on a file in another encoding: only the ASCII
        // package declaration matters here.
        String pkg = packageOf(new String(Files.readAllBytes(file), StandardCharsets.UTF_8));
        String name = file.getFileName().toString();
        String key = pkg.isEmpty() ? name : pkg.replace('.', '/') + "/" + name;
        String path = base.relativize(file.toAbsolutePath().normalize()).toString();
        entries.putIfAbsent(key, path.replace('\\', '/'));
      }
    }
    return entries;
  }

  /** Writes {@code entries} to {@value #RESOURCE} under {@code outputDirectory}. */
  public static void write(Path outputDirectory, Map<String, String> entries) throws IOException {
    StringBuilder text = new StringBuilder();
    new TreeMap<>(entries).forEach((key, path) -> text.append(key).append('=').append(path).append('\n'));
    Path file = outputDirectory.resolve(RESOURCE);
    Files.createDirectories(file.getParent());
    Files.writeString(file, text, StandardCharsets.UTF_8);
  }

  /**
   * For Gradle and other builds without the Maven plugin: {@code MODULE_DIR OUTPUT_DIR
   * SOURCE_ROOT...}. Writes {@value #RESOURCE} under OUTPUT_DIR.
   */
  public static void main(String[] args) throws IOException {
    if (args.length < 3) {
      System.err.println("usage: SourceIndex MODULE_DIR OUTPUT_DIR SOURCE_ROOT...");
      System.exit(2);
    }
    Path module = Path.of(args[0]);
    Path root = repositoryRoot(module);
    if (root == null) {
      System.err.println(noRepositoryWarning(module));
      root = module;
    }
    List<Path> sourceRoots = new ArrayList<>();
    for (int i = 2; i < args.length; i++) sourceRoots.add(Path.of(args[i]));
    write(Path.of(args[1]), entries(root, sourceRoots));
  }

  static String noRepositoryWarning(Path module) {
    return "sqlcommenter-source-index: no .git at or above "
        + module.toAbsolutePath().normalize()
        + ", so source paths are written relative to the module directory, not the repository"
        + " root. Build from a checkout that includes .git to get repository paths.";
  }
}
