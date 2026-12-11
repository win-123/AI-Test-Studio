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

## Workbench integration

The Java white-box workbench now accepts a user-selected JaCoCo XML file and imports it through the Host API:

- Reports are associated with an existing Test Studio project and persisted in the `java_coverage_reports` domain table (domain version 8).
- The Host reparses the XML, enforces the parser's 20 MiB XML limit, rejects unknown projects and unsafe XML, and caps the parsed persisted record at 18 MiB.
- The workbench lists previously imported reports for the selected project and displays report-provided line, branch, instruction, method and class coverage, plus uncovered methods and source lines.
- Switching projects clears the previous report selection before loading that project's reports.
- A missing counter is shown as unavailable; a counter with zero executable elements remains null/— rather than being fabricated as 0%.

## Boundaries and next increments

Current association is project-level. Source-level correlation between JaCoCo classes/methods and Tree-sitter declarations, call-chain impact, risk scoring, AI-generated gap tests, coverage trends and project quality gates remain follow-up work.

Coverage values must come from imported runtime instrumentation. Static source/WAR analysis alone must never be presented as execution coverage.
