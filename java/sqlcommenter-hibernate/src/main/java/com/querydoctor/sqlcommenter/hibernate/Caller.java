package com.querydoctor.sqlcommenter.hibernate;

/**
 * The application code that issued a statement.
 *
 * @param file source path and line, {@code orders/src/main/java/com/acme/OrderService.java:42}
 *     from a jar's source index or an absolute path from a build directory; null when neither
 *     names the file
 * @param funcName {@code SimpleClassName.method}
 */
record Caller(String file, String funcName) {}
