package com.querydoctor.sqlcommenter.hibernate;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.Reader;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.CodeSource;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.concurrent.ConcurrentHashMap;

/**
 * The path of a class's source file, as SPEC.md section 2.1 asks for it: absolute, or relative to
 * the repository root, never shortened.
 *
 * <p>A stack frame names the source file but not its directory. A class loaded from a build
 * directory (Maven's target/classes, Gradle's build/classes/java/main) sits in a module whose
 * sources are on disk, so the path is the module's real source file. A class loaded from a jar
 * built with sqlcommenter-source-index takes its repository-relative path from the index that
 * plugin wrote into the jar. Anything else gets no path.
 *
 * <p>The same file is copied into each Java package in this repository, as CallerFinder is: the
 * packages have no common parent to share it from.
 */
final class SourcePaths {
  private SourcePaths() {}

  /** Written by sqlcommenter-source-index: one {@code key=path} line per source file. */
  static final String INDEX = "META-INF/sqlcommenter/source-index.txt";

  // A class has one source file, so each map ends up with one entry. "" means no path.
  private static final ClassValue<Map<String, String>> RESOLVED =
      new ClassValue<>() {
        @Override
        protected Map<String, String> computeValue(Class<?> type) {
          return new ConcurrentHashMap<>(1);
        }
      };

  // One merged index per class loader; weak, so an undeployed app's loader can be collected.
  private static final Map<ClassLoader, Map<String, String>> INDEXES =
      Collections.synchronizedMap(new WeakHashMap<>());

  /** The source path of {@code type}, compiled from {@code fileName}, or null. */
  static String of(Class<?> type, String fileName) {
    String path =
        RESOLVED.get(type).computeIfAbsent(fileName, name -> {
          try {
            String resolved = resolve(type, name);
            return resolved == null ? "" : resolved;
          } catch (RuntimeException e) {
            // A path is never worth failing the statement over.
            return "";
          }
        });
    return path.isEmpty() ? null : path;
  }

  private static String resolve(Class<?> type, String fileName) {
    String key = key(type.getName(), fileName);
    String built = fromBuildDirectory(location(type), key, fileName);
    if (built != null) return built;
    ClassLoader loader = type.getClassLoader();
    return loader == null ? null : INDEXES.computeIfAbsent(loader, SourcePaths::load).get(key);
  }

  /** {@code com/acme/OrderService.java}: the source file under its package's directory. */
  static String key(String className, String fileName) {
    int dot = className.lastIndexOf('.');
    return dot < 0 ? fileName : className.substring(0, dot).replace('.', '/') + "/" + fileName;
  }

  private static Path location(Class<?> type) {
    try {
      CodeSource source = type.getProtectionDomain().getCodeSource();
      if (source == null || source.getLocation() == null) return null;
      URL url = source.getLocation();
      return "file".equals(url.getProtocol()) ? Path.of(url.toURI()) : null;
    } catch (Exception e) {
      return null;
    }
  }

  /**
   * The absolute path of the source file, when {@code location} is a build directory and the file
   * is on disk: target/classes and target/test-classes (Maven), build/classes/LANGUAGE/SET
   * (Gradle). Null otherwise; the file is checked so a guess is never sent.
   */
  static String fromBuildDirectory(Path location, String key, String fileName) {
    if (location == null || location.getNameCount() < 3) return null;
    Path module;
    String set;
    String name = location.getFileName().toString();
    Path parent = location.getParent();
    if (parent.getFileName().toString().equals("target")
        && (name.equals("classes") || name.equals("test-classes"))) {
      module = parent.getParent();
      set = name.equals("classes") ? "main" : "test";
    } else if (location.getNameCount() >= 4
        && parent.getParent().getFileName().toString().equals("classes")
        && parent.getParent().getParent().getFileName().toString().equals("build")) {
      module = parent.getParent().getParent().getParent();
      set = name;
    } else {
      return null;
    }
    if (module == null) return null;
    // Kotlin files often sit under src/main/java in a mixed module, so both directories are tried.
    Set<String> languages = new LinkedHashSet<>();
    languages.add(language(fileName));
    languages.add("java");
    languages.add("kotlin");
    for (String language : languages) {
      Path file = module.resolve("src").resolve(set).resolve(language).resolve(key);
      if (Files.isRegularFile(file)) return file.toString().replace('\\', '/');
    }
    return null;
  }

  private static String language(String fileName) {
    String extension = fileName.substring(fileName.lastIndexOf('.') + 1);
    return extension.equals("kt") ? "kotlin" : extension;
  }

  /** Every index on the loader's class path, merged; the first entry for a key wins. */
  static Map<String, String> load(ClassLoader loader) {
    Map<String, String> index = new HashMap<>();
    try {
      Enumeration<URL> urls = loader.getResources(INDEX);
      while (urls.hasMoreElements()) {
        try (Reader reader =
            new InputStreamReader(urls.nextElement().openStream(), StandardCharsets.UTF_8)) {
          read(reader, index);
        }
      }
    } catch (IOException | RuntimeException e) {
      // An unreadable index leaves the classes it covers without a path.
    }
    return index;
  }

  static void read(Reader reader, Map<String, String> index) throws IOException {
    BufferedReader lines = new BufferedReader(reader);
    for (String line = lines.readLine(); line != null; line = lines.readLine()) {
      int equals = line.indexOf('=');
      if (equals > 0) index.putIfAbsent(line.substring(0, equals), line.substring(equals + 1));
    }
  }
}
