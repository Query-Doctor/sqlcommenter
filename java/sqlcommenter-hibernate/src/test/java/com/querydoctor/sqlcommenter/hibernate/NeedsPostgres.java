package com.querydoctor.sqlcommenter.hibernate;

import org.junit.jupiter.api.extension.ConditionEvaluationResult;
import org.junit.jupiter.api.extension.ExecutionCondition;
import org.junit.jupiter.api.extension.ExtensionContext;

/**
 * Runs an end-to-end test class when SQLCOMMENTER_PG names a Postgres. Without one it is skipped,
 * unless SQLCOMMENTER_REQUIRE_PG is set, as CI sets it: then it fails, so a lost database cannot
 * turn the run green.
 */
final class NeedsPostgres implements ExecutionCondition {
  @Override
  public ConditionEvaluationResult evaluateExecutionCondition(ExtensionContext context) {
    String pg = System.getenv("SQLCOMMENTER_PG");
    if (pg != null && !pg.isBlank()) return ConditionEvaluationResult.enabled("SQLCOMMENTER_PG is set");
    String required = System.getenv("SQLCOMMENTER_REQUIRE_PG");
    if (required != null && !required.isBlank()) {
      throw new IllegalStateException("SQLCOMMENTER_REQUIRE_PG is set but SQLCOMMENTER_PG is not");
    }
    return ConditionEvaluationResult.disabled("SQLCOMMENTER_PG is not set");
  }
}
