# sqlcommenter-source-index

Writes an index of source paths into your jar, so
[sqlcommenter-hibernate](../sqlcommenter-hibernate/README.md) and
[sqlcommenter-mybatis](../sqlcommenter-mybatis/README.md) can tag a statement sent from that jar
with the repository path of the code that sent it.

A Java stack frame names the source file (`OrderService.java`) but not its directory. When a
class runs from a build directory such as `target/classes`, the packages find the file on disk.
When it runs from a jar, the sources are gone, and without this index the packages send no `file`
tag at all: [SPEC.md](../../SPEC.md) section 2.1 forbids a shortened path such as
`com/acme/OrderService.java`, which cannot be opened and can name two files.

## Maven

```xml
<plugin>
  <groupId>com.querydoctor</groupId>
  <artifactId>sqlcommenter-source-index-maven-plugin</artifactId>
  <version>0.1.0</version>
  <executions>
    <execution>
      <goals>
        <goal>index</goal>
      </goals>
    </execution>
  </executions>
</plugin>
```

The `index` goal runs in `process-classes` and writes `META-INF/sqlcommenter/source-index.txt`
into `target/classes`, so the jar, and a Spring Boot jar built from it, carries the file. In a
multi-module build, add the plugin to every module whose classes send SQL; each jar gets its own
index, and the packages merge every index on the class path.

`-Dsqlcommenter.sourceIndex.skip=true` skips the goal.

## Gradle

There is no Gradle plugin: one needs the Gradle API to build and the Gradle Plugin Portal to
publish, and this repository builds Java with Maven alone. The plugin's jar has a command-line
entry point instead, which a task in `build.gradle.kts` runs:

```kotlin
val sqlcommenterSourceIndex by configurations.creating

dependencies {
    sqlcommenterSourceIndex("com.querydoctor:sqlcommenter-source-index-maven-plugin:0.1.0")
}

val sqlcommenterIndex by tasks.registering(JavaExec::class) {
    val sources = sourceSets.main.get().allSource
    val output = layout.buildDirectory.dir("sqlcommenter-source-index")
    classpath = sqlcommenterSourceIndex
    mainClass = "com.querydoctor.sqlcommenter.sourceindex.SourceIndex"
    args(projectDir, output.get().asFile, *sources.srcDirs.toTypedArray())
    inputs.files(sources)
    outputs.dir(output)
}

tasks.processResources {
    from(sqlcommenterIndex)
}
```

This was run on Gradle 9.9 with the configuration cache on, for Java sources and, with the Kotlin
JVM plugin applied, Kotlin sources.

## What the index holds

One line per `.java` and `.kt` file in the module's source roots:

```text
com/acme/orders/OrderService.java=services/orders/src/main/java/com/acme/orders/OrderService.java
```

The key is the file's package, read from its `package` declaration, as a directory, plus the file
name: what a stack frame gives. Kotlin lets a file's directory differ from its package, so the key
is not taken from the directory. The value is the path from the repository root, which is the
nearest directory at or above the module that holds `.git` (a directory, or the file a worktree
or submodule has). Lines are sorted and the file has no timestamp, so the jar stays reproducible.

Sources under the build directory, such as annotation-processor output, are left out: they are
not in the repository, so their classes get no `file`.

Without `.git` at or above the module, the paths start at the module directory instead, and the
build logs a warning. This happens in a Docker build whose context leaves `.git` out. The module
directory is the only root such a build has: an absolute path would name the build container's
copy (`/app/src/...`), which no reader can open either. When the module sits at the repository
root, the two paths are the same. When it does not, the path lacks the module's directory, which
SPEC.md does not allow, so build with `.git` present.

## Tests

```shell
mvn test        # the index writer
src/it/run.sh   # needs SQLCOMMENTER_PG=user:password@host:port/db, with pg_stat_statements
```

`src/it/run.sh` installs this plugin and both packages, builds `src/it/shop` with the index, and
runs it four ways against Postgres: from `target/classes`, from a class path of jars, with
`java -jar` on a Spring Boot jar, and from a jar built without the index. It checks the `file` tag
Postgres stored each time.
