# Phase 27: Persisted Java coverage comparison reports

## Goal

Turn the Phase 26 in-memory JaCoCo snapshot comparison into a durable, project-scoped report that can be revisited in the Java white-box workspace and unified report center.

## Behavior

- A user selects two distinct saved snapshots from the currently selected project and explicitly saves the comparison.
- The Host reloads both snapshots from the durable domain, verifies that both belong to the requested project, and calculates all persisted deltas server-side.
- The comparison record stores snapshot references, report names, creation time, before/after uncovered-method counts, and bounded aggregate JaCoCo counter deltas.
- The workspace lists the saved comparisons for the selected project.
- The unified project report endpoint exposes comparisons as `java-coverage-delta` reports.
- Project changes clear the active snapshot selection and load only that project's comparison history.

## Validation and security

- Missing counters and null percentages remain null and are never inferred from static analysis.
- Same-snapshot comparisons are rejected.
- Missing snapshots return 404; cross-project references return 409.
- The comparison schema is strict and bounded to six JaCoCo counter types.
- No raw XML, source, class bytes, archive contents, API payloads, or credentials are stored.
- A report-to-report difference is not represented as proof that an API execution caused a coverage change.

## Domain compatibility

The `ai_test_studio` domain advances to version 9 and declares compatibility with versions 1 through 8. A new `javaCoverageComparisons` table stores the bounded summaries.

## Validation

Schema tests cover valid summaries, strict rejection of raw evidence fields, malformed snapshot references, and counter bounds. GitHub Actions remains the authoritative typecheck, lint, build, and integration validation.
