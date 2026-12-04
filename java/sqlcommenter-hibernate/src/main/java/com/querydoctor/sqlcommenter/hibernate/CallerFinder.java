package com.querydoctor.sqlcommenter.hibernate;

import java.security.CodeSource;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/** Finds the application code that issued a statement. */
final class CallerFinder {
  private CallerFinder() {}

  private static final StackWalker WALKER =
      StackWalker.getInstance(StackWalker.Option.RETAIN_CLASS_REFERENCE);

  // Frameworks, drivers, pools and the JDK sit between the app and the statement.
  private static final String[] LIBRARY_PREFIXES = {
    "org.hibernate.",
    "jakarta.persistence.",
    "javax.persistence.",
    "org.springframework.",
    "org.postgresql.",
    "com.zaxxer.",
    "net.bytebuddy.",
    "java.",
    "javax.",
    "jdk.",
    "sun.",
    "com.sun.",
    "kotlin.",
    "kotlinx.",
  };

  // Generated subclasses: a lazy proxy, a Spring AOP proxy, a ByteBuddy class.
  private static final String[] GENERATED_MARKERS = {
    "$HibernateProxy$", "$$SpringCGLIB$$", "$$EnhancerBySpringCGLIB$$", "$ByteBuddy$",
  };

  // This package's own classes, by name, so an app or test in the same package still counts.
  private static final Set<String> OWN_CLASSES =
      Set.of(
          CallerFinder.class.getName(),
          Comments.class.getName(),
          SqlCommenterStatementInspector.class.getName());

  private static final ClassValue<String> SOURCE_ROOTS =
      new ClassValue<>() {
        @Override
        protected String computeValue(Class<?> type) {
          String location = null;
          try {
            CodeSource source = type.getProtectionDomain().getCodeSource();
            if (source != null && source.getLocation() != null) {
              location = source.getLocation().toString();
            }
          } catch (SecurityException ignored) {
            // No location: the path starts at the package.
          }
          return location;
        }
      };

  static Optional<Caller> find() {
    return WALKER.walk(
        frames ->
            find(
                frames,
                frame ->
                    sourceRoot(SOURCE_ROOTS.get(frame.getDeclaringClass()), frame.getFileName())));
  }

  static Optional<Caller> find(
      Stream<StackWalker.StackFrame> frames, Function<StackWalker.StackFrame, String> sourceRootOf) {
    return frames
        .filter(frame -> isAppClass(frame.getClassName()))
        .filter(frame -> frame.getFileName() != null && frame.getLineNumber() > 0)
        .findFirst()
        .map(frame -> new Caller(file(frame, sourceRootOf.apply(frame)), funcName(frame)));
  }

  static boolean isAppClass(String className) {
    for (String prefix : LIBRARY_PREFIXES) {
      if (className.startsWith(prefix)) return false;
    }
    for (String marker : GENERATED_MARKERS) {
      if (className.contains(marker)) return false;
    }
    return !OWN_CLASSES.contains(className);
  }

  private static String file(StackWalker.StackFrame frame, String sourceRoot) {
    String className = frame.getClassName();
    int dot = className.lastIndexOf('.');
    String directory = dot < 0 ? "" : className.substring(0, dot).replace('.', '/') + "/";
    return sourceRoot + directory + frame.getFileName() + ":" + frame.getLineNumber();
  }

  private static final Pattern LAMBDA = Pattern.compile("lambda\\$(.+)\\$\\d+");

  private static String funcName(StackWalker.StackFrame frame) {
    String className = frame.getClassName();
    String simple = className.substring(className.lastIndexOf('.') + 1);
    // `Outer$1` is an anonymous class inside Outer: name it after Outer.
    simple = simple.replaceAll("\\$\\d.*$", "").replace('$', '.');
    String method = frame.getMethodName();
    Matcher lambda = LAMBDA.matcher(method);
    if (lambda.matches()) method = lambda.group(1);
    return simple + "." + method;
  }

  // target/classes, target/test-classes (Maven) and build/classes/<language>/<set> (Gradle).
  private static final Pattern MAVEN = Pattern.compile(".*/target/(test-)?classes/?$");
  private static final Pattern GRADLE = Pattern.compile(".*/build/classes/[^/]+/([^/]+)/?$");

  /**
   * The source set a class was compiled from, when it was loaded from a build directory:
   * {@code src/test/java/} for target/test-classes. Tests run from there, so this is what lets a
   * reader tell a test helper's query from the app's. Classes from a jar get no prefix.
   */
  static String sourceRoot(String location, String fileName) {
    if (location == null || !location.startsWith("file:")) return "";
    String set;
    Matcher maven = MAVEN.matcher(location);
    Matcher gradle = GRADLE.matcher(location);
    if (maven.matches()) {
      set = maven.group(1) == null ? "main" : "test";
    } else if (gradle.matches()) {
      set = gradle.group(1);
    } else {
      return "";
    }
    return "src/" + set + "/" + language(fileName) + "/";
  }

  private static String language(String fileName) {
    String extension = fileName.substring(fileName.lastIndexOf('.') + 1);
    return extension.equals("kt") ? "kotlin" : extension;
  }
}
