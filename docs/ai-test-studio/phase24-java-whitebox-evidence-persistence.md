# Phase 24: Java white-box evidence persistence

## Goal

Turn the Phase 23 session-only Java white-box analysis into a project-linked, durable evidence record without uploading raw application files or expanding the security boundary.

## User workflow

1. Select an existing AI Test Studio project in the Java white-box workspace.
2. Import JaCoCo XML, Java source files, class files, and/or a WAR/JAR inventory as in Phase 23.
3. Review coverage counters, uncovered methods, Spring endpoints, API-to-endpoint matches, and diagnostics.
4. Choose **保存分析快照** to save a bounded summary against the selected project.
5. Reopen the project later or open the unified report center to review saved Java coverage snapshots.

## Persisted data

The `ai_test_studio` domain advances to version 7 and adds `javaCoverageSnapshots`. Each snapshot stores:
- Project ID, report name, and import timestamp.
- Aggregate JaCoCo counters and percentages.
- Total uncovered-method count and at most 200 uncovered method identities.
- Counts of imported source files, class files, archive entries, Spring endpoints, and API cases.
- API-to-endpoint match-state counts (matched, ambiguous, method_unknown, unmatched).

The unified `GET /api/test-studio/reports` response includes these records as `java-coverage` reports with line, branch, and method coverage summaries.

## Security and limits

- Raw Java source, class bytes, WAR/JAR bytes, archive entry paths, full call graphs, API URLs, request bodies, and credentials are not sent to the Host or persisted in the new table.
- Snapshot input is validated by a strict schema; method identities and aggregate counts are bounded.
- Existing Host request-size limits remain in force. The uncovered-method detail list is capped at 200 entries.
- A snapshot is a report of imported evidence, not proof that a particular API test executed a method.
- No JaCoCo report means coverage percentages remain null; static analysis never fabricates runtime coverage.
- The raw files and detailed analysis remain in browser memory and must be re-imported to perform deeper inspection.

## Compatibility

Domain version 7 declares versions 1 through 6 compatible. Existing project, requirement, scenario, secret metadata, and execution records are unchanged. The new snapshot table starts empty for existing installations.

## Validation

Focused schema tests cover valid snapshots, rejection of raw source fields, invalid match states, and list bounds. GitHub Actions remains authoritative for package typecheck, build, Host integration, and persistence migration tests.
