package com.querydoctor.sqlcommenter.hibernate;

/**
 * The application code that issued a statement.
 *
 * @param file source path and line, {@code com/acme/OrderService.java:42}; prefixed with the
 *     source set ({@code src/main/java/}) when the class was loaded from a build directory
 * @param funcName {@code SimpleClassName.method}
 */
record Caller(String file, String funcName) {}
