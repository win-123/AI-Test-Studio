# Phase 19: Java white-box coverage foundation

## Scope

Phase 19 starts with a safe, dependency-free JaCoCo XML import package. It does not execute Java code, inspect arbitrary WAR files, or claim runtime coverage when no JaCoCo report exists.

## JaCoCo import

The new `@ai-test-studio/java-coverage` package parses JaCoCo XML reports and exposes:

- report-level instruction, branch, line, complexity, method and class counters;
- package and class hierarchy, source file names and method JVM descriptors;
- line-level instruction and branch coverage;
- uncovered classes, methods, lines and branch locations;
- `null` percentage when a counter has no executable elements.

The importer rejects DTD/custom entity declarations, unknown or unterminated entity references, duplicate attributes, invalid XML character references, malformed XML, negative/non-integer counters, and reports larger than 20 MiB by default. The size limit is configurable.

## Boundaries and next increments

This package is a parser/domain foundation only. It is not yet wired into Desktop project storage or the report center. Follow-up work should add workspace-confined file selection, durable report association, source-line mapping, call-chain correlation, risk scoring, AI-generated gap tests, coverage trends and project quality gates.

Coverage values must come from imported runtime instrumentation. Static source/WAR analysis alone must never be presented as execution coverage.
