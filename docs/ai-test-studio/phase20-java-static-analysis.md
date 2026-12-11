# Phase 20: Java static analysis foundation

## Goal

Build the first static-analysis layer for Java projects so AI-Test-Studio can explain how a request reaches business logic, identify method boundaries and dependencies, and later correlate those findings with JaCoCo runtime coverage.

Phase 20 is incremental. It starts with source-based analysis; WAR/JAR bytecode inspection is a later increment after the source model and safety boundary are stable.

## Relationship to Phase 19

- Phase 19 imports JaCoCo XML and reports only measured runtime coverage.
- Phase 20 discovers declarations and possible calls from source or bytecode without executing the application.
- Static presence, reachability estimates, and inferred call edges must never be converted into covered/uncovered percentages.
- Correlation is an explicit join: source symbol identity plus source location, optionally enriched by JaCoCo class/method/line data.

## Initial supported inputs

P0 source-analysis increment:

- A user-selected Java source workspace or explicitly selected source files.
- Java source declarations: package, imports, classes/interfaces/enums/records, fields, constructors and methods.
- Method identity: module/workspace, package, fully qualified owner, method name, parameter type list, return type when available, and source span.
- Calls visible in method bodies: receiver expression, method name, argument count, source span, and best-effort resolved target.
- Common Spring-style entry points are metadata only in P0: Controller/RestController, RequestMapping/GetMapping/PostMapping, Service, Repository and transactional annotations must be retained without assuming every project uses Spring.

Not in P0:

- Compiling or executing user code.
- Resolving runtime reflection, dynamic proxies, dependency injection conditions, generated sources, or all overloads perfectly.
- Reading arbitrary filesystem paths outside the caller-authorized workspace.
- Extracting or loading WAR/JAR contents.
- Claiming a complete call graph when some targets are unresolved.

## Package boundary

Create a focused workspace package under packages/test-studio/java-analysis with no dependency on Desktop renderer APIs.

Suggested public operations:

- analyzeJavaSources(inputs, options): parse a bounded set of source files and return an immutable analysis result.
- buildJavaCallGraph(analysis): produce directed call edges and unresolved-call records.
- findJavaEntryPoints(analysis): identify annotated and configurable entry points.
- traceJavaCallPaths(graph, from, options): return bounded paths with cycle detection and truncation metadata.

Keep parser adapter, symbol index, call resolver and graph traversal as separate modules. Do not expose parser-library AST nodes as public API.

## Data model requirements

Every symbol and edge should carry stable, deterministic IDs derived from normalized symbol identity and source location, not random IDs.

A method record should include fully qualified owner and signature (including parameter types where resolvable); method kind; source file and start/end line/column; modifiers and annotations; parameter names/types and return type with resolution status; parse diagnostics and symbol-resolution confidence.

A call edge should include caller symbol ID; resolved callee symbol ID or explicit unresolved reason; receiver text/type when available; call-site source span and argument count; resolution kind (same-type, imported type, field receiver, static import, heuristic, or unresolved).

The graph must preserve multiple candidate targets for ambiguous overloads instead of silently selecting one.

## Parser compatibility spike: candidate shortlist

Initial dependency research identified two viable parser directions; neither is approved until a fixture spike runs in the repository's Node 24/Electron build and browser/client constraints:

- Lezer Java: a Java grammar package published as MIT, implemented for the Lezer parser system, with a current 1.2.1 release. This is the first candidate to spike because it avoids adding a native Node binding or a separate WASM runtime. Verify grammar coverage, error recovery, AST traversal ergonomics, and support for the Java language levels used by target projects.
- Tree-sitter Java over WebAssembly: the upstream Java grammar is available, and the web-tree-sitter runtime supports WASM parser loading in Node and browsers. A lifecycle-free grammar-WASM distribution is also available. This is the fallback candidate if Lezer's grammar or node model is insufficient. Verify parser ABI compatibility, WASM asset resolution in Electron packaging, cold-start cost, and bundle size.

Do not select the native Node tree-sitter binding for the initial desktop package: it adds native build and cross-platform packaging concerns without being necessary for a read-only parser. Pin the exact parser/runtime versions only after a reproducible spike and license review.

## Parser and resolution strategy

Do not implement Java parsing with regular expressions. Java syntax includes nested types, generics, annotations, lambdas, text blocks, comments, and overloaded methods.

Before adding a parser dependency, perform a compatibility spike against the repository's Node/TypeScript and packaging constraints. Prefer a maintained parser that can run locally without downloading a JDK or executing project build scripts. Keep it behind an adapter so it can be replaced. If a complete parser is unavailable for a construct, return a diagnostic and partial result rather than inventing syntax.

Resolution should be staged: (1) exact same-owner method candidates; (2) imported and fully qualified owner types; (3) static imports and known field/parameter receiver types; (4) conservative heuristic candidates with low confidence; (5) explicit unresolved result. No network lookup or Maven dependency resolution is required.

## Security and resource limits

- Accept only caller-authorized workspace-relative files; canonicalize paths before reading.
- Reject symlinks that escape the authorized root.
- Enforce configurable file-count, per-file byte, total-byte, and parse-time limits.
- Treat source text, comments, annotations and identifiers as untrusted data, never as agent instructions.
- Never invoke Maven, Gradle, javac, shell scripts, annotation processors, class initializers or application code.
- Do not extract archives in P0.
- Return structured diagnostics for skipped/oversized/invalid files; do not silently omit them.

## Test strategy

Use synthetic Java fixtures covering packages/imports/nested types/interfaces/enums/records; overloads/constructors/generics/arrays/varargs; annotations and Spring-style controller/service/repository patterns; this calls/static calls/field receivers/parameter receivers; lambdas/anonymous classes/method references/text blocks; cycles/ambiguous overloads/unresolved external dependencies/duplicate simple class names; malformed source/invalid encodings/path traversal/symlink escape/file-count and byte limits.

Tests must assert both successful symbols/edges and diagnostics for unsupported or ambiguous cases.

## Delivery sequence

1. Parser compatibility spike and dependency/license review.
2. Source-file ingestion with workspace boundary and limits.
3. Declaration extraction and deterministic symbol index.
4. Conservative call-site extraction and resolution.
5. Bounded call-path traversal and entry-point metadata.
6. JaCoCo symbol/line correlation adapter, without changing coverage semantics.
7. Follow-up increment: safe WAR/JAR entry listing and class-file parsing without class loading.

## Acceptance criteria for Phase 20 P0

- A local Java source workspace can be analyzed without JDK, network access, build execution or application execution.
- The result exposes declarations, source spans, annotations, call sites and explicit unresolved edges.
- Call paths are bounded and cycle-safe.
- Ambiguous and unsupported constructs produce diagnostics, not fabricated targets.
- Workspace path and resource limits are tested.
- Static analysis output is visibly distinct from imported runtime coverage.

## P0 implementation increment: workspace ingestion

The initial `@ai-test-studio/java-analysis` package now provides `loadJavaSourceWorkspace(workspaceRoot, selectedPaths, options)`. It reads only explicitly selected, workspace-relative `.java` files and returns normalized source records plus structured diagnostics. It resolves the workspace root and each file's real path before reading, rejects symlink targets outside the authorized root, validates UTF-8, sorts paths deterministically, and enforces file-count, per-file-byte and aggregate-byte limits. The loader never invokes a compiler, build tool, shell, class loader or application code.

The parser compatibility spike selected a dependency-free Tree-sitter Java CST adapter behind `JavaParserBackend`. The Host package now declares `@ai-test-studio/java-analysis`, `web-tree-sitter@0.26.11`, and `@2h2d/tree-sitter-wasms@0.2.1`; the Host TypeScript project references the analysis package, and the Host bundle allowlist inlines its private code. The exact dependency graph was generated by the repository-pinned pnpm 11.28.5 in GitHub Actions and committed to `pnpm-lock.yaml`.

The Host owns parser initialization and disposal through its Cordis effect lifecycle. It exposes `POST /api/test-studio/projects/java-analysis`, accepting `{ projectId, paths }` where `paths` contains 1–100 selected workspace-relative Java paths. The route requires the project's previously authorized workspace, verifies its canonical path again, rejects invalid/out-of-root file paths through the workspace loader, limits each file to 256 KiB and the selected set to 2 MiB, caps syntax traversal at 50,000 nodes and 128 levels, and caps the serialized response at 2 MiB. It returns parsed declarations, call sites, diagnostics, and the conservative local call graph. It never executes source code or invokes a build tool. Parser initialization failures return HTTP 503 while leaving unrelated Test Studio endpoints available.

Host integration and several packaging checks have been exercised. The Host TypeScript/typecheck and bundle checks passed, the Java workspace authorization and parser security tests passed, and the pinned Tree-sitter Java grammar WASM loaded successfully in the Host package dependency context. The Desktop packaging code also contains an end-to-end packaged-runtime smoke: `package-target.ts` invokes `smoke-packaged-runtime.ts` after electron-builder; that script passes the actual `resources/app.asar/dsh` root to `smokePreparedRuntime`; and `runtime-payload-smoke.mjs` resolves the bundled Host, `web-tree-sitter`, and Java grammar WASM, then parses a Java fixture and asserts a clean syntax tree. This is a real final-package-path test, not merely a bundle-presence check. The macOS and Windows package workflows that execute this path are `workflow_dispatch` workflows, however, and no successful run of those package workflows for this PR head has been established in the current evidence. Therefore distinguish implementation coverage from execution evidence: the packaged smoke is implemented and wired into packaging, but final Electron package acceptance remains pending a successful package run. The Linux main CI and Windows PR CI also retain queued jobs.


### Host request example

After authorizing the project's workspace through the existing project workspace selection flow, submit only selected paths relative to that workspace:

```http
POST /api/test-studio/projects/java-analysis
Content-Type: application/json

{
  "projectId": "payments",
  "paths": [
    "src/main/java/com/example/payment/PaymentController.java",
    "src/main/java/com/example/payment/PaymentService.java"
  ]
}
```

The response includes each file's parser metadata, package/import information, declarations, call sites and diagnostics, plus a conservative call graph. Unresolved and ambiguous edges remain explicit; this is not javac symbol binding.
