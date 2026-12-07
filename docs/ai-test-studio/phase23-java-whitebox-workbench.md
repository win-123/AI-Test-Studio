# Phase 23: Java white-box workbench integration

## User workflow

The Test Studio navigation now includes a Java white-box workspace. It reuses the existing project list and current API request collection rather than introducing a parallel API-case model.

The workspace accepts:
- JaCoCo XML for runtime line, branch, method and instruction coverage.
- Individual Java `.class` files for class metadata, method bytecode, symbolic calls and direct Spring annotations.
- Java source files for lexical method indexing and conservative source-line correlation.
- WAR/JAR files for bounded central-directory inventory.

## Analysis flow

1. Select an existing project as the current workspace context.
2. Import a JaCoCo XML report to populate real runtime coverage counters and uncovered methods.
3. Import the Controller/Service/Repository class files to build a symbolic bytecode call graph and identify direct Spring MVC mappings.
4. Import Java source files to link uncovered methods to source method IDs and line numbers when the match is unique.
5. Import HAR/OpenAPI requests in the API workspace; the white-box workspace matches the in-memory request collection to Spring routes and reports downstream components and JaCoCo method coverage status.

Ambiguous routes, unspecified HTTP methods, missing bytecode targets and missing coverage reports remain explicitly unresolved. Static links do not prove that a particular API test executed a method.

## Security and limitations

- File parsing runs in the renderer's current memory; imported content is not uploaded to the Host.
- JaCoCo XML retains the parser's 20 MiB default limit and rejects DTD/custom entities.
- WAR/JAR analysis reads bounded ZIP metadata only. It does not extract or inflate archive entries. Users must separately select individual class files for bytecode analysis.
- Individual class files are parsed as bytes; application classes are never loaded or executed.
- Java source analysis is lexical and best-effort, not a compiler AST.
- Imported evidence and selected project context are session-only in this phase; they are not yet persisted to project storage or included in the unified report center.
- Coverage is shown only when a JaCoCo report is supplied. Static source or archive analysis never fabricates runtime coverage.

## Validation

GitHub Actions is authoritative for TypeScript, package build and test results. No local test run is claimed.
