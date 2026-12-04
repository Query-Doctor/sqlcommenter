package com.querydoctor.sqlcommenter.sourceindex;

import java.io.File;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.apache.maven.plugin.AbstractMojo;
import org.apache.maven.plugin.MojoExecutionException;
import org.apache.maven.plugins.annotations.LifecyclePhase;
import org.apache.maven.plugins.annotations.Mojo;
import org.apache.maven.plugins.annotations.Parameter;

/**
 * Writes {@value SourceIndex#RESOURCE} into the class output directory, so the jar maps each
 * source file to its path from the repository root.
 */
@Mojo(name = "index", defaultPhase = LifecyclePhase.PROCESS_CLASSES, threadSafe = true)
public class SourceIndexMojo extends AbstractMojo {
  @Parameter(defaultValue = "${project.basedir}", readonly = true, required = true)
  private File basedir;

  @Parameter(defaultValue = "${project.compileSourceRoots}", readonly = true, required = true)
  private List<String> compileSourceRoots;

  @Parameter(defaultValue = "${project.build.directory}", readonly = true, required = true)
  private File buildDirectory;

  @Parameter(defaultValue = "${project.build.outputDirectory}", readonly = true, required = true)
  private File outputDirectory;

  /** Skips the index; the classes then carry no {@code file} tag when run from the jar. */
  @Parameter(property = "sqlcommenter.sourceIndex.skip", defaultValue = "false")
  private boolean skip;

  @Override
  public void execute() throws MojoExecutionException {
    if (skip) {
      getLog().info("Skipping the sqlcommenter source index");
      return;
    }
    Path module = basedir.toPath();
    Path root = SourceIndex.repositoryRoot(module);
    if (root == null) {
      getLog().warn(SourceIndex.noRepositoryWarning(module));
      root = module;
    }
    // Generated sources (annotation processors, code generators) live under target/ and are not
    // in the repository, so they get no path.
    Path build = buildDirectory.toPath().toAbsolutePath().normalize();
    List<Path> sourceRoots = new ArrayList<>();
    for (String sourceRoot : compileSourceRoots) {
      Path path = Path.of(sourceRoot).toAbsolutePath().normalize();
      if (!path.startsWith(build)) sourceRoots.add(path);
    }
    try {
      Map<String, String> entries = SourceIndex.entries(root, sourceRoots);
      if (entries.isEmpty()) return;
      SourceIndex.write(outputDirectory.toPath(), entries);
      getLog().info("Indexed " + entries.size() + " source files relative to " + root);
    } catch (IOException e) {
      throw new MojoExecutionException("Could not write the sqlcommenter source index", e);
    }
  }
}
