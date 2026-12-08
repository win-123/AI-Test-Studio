# @ai-test-studio/java-analysis

Workspace-confined Java source ingestion and parser-neutral static analysis contracts.

## Current capabilities

- Load only explicitly selected workspace-relative `.java` files.
- Reject path traversal, symlink escapes, invalid UTF-8 and oversized inputs.
- Normalize parser output into stable package/import/declaration and call-site records.
- Preserve overloaded methods as distinct declarations and retain source ranges.
- Capture method invocations and object creation expressions with their enclosing caller declaration, receiver expression, argument count and source range.
- Preserve direct superclass and interface names as distinct declaration metadata (`superClass` and `interfaces`), while retaining the legacy flattened `superTypes` field for compatibility.
- Build a conservative call graph across the selected source set: resolve unique same-type calls, selected cross-file type-qualified calls, and explicitly imported cross-file constructors using package/import metadata; resolve explicit `super.method()` calls only to a unique declaration on the directly declared superclass, and preserve ambiguous, external/dynamic, unsupported hierarchy, and unresolved calls explicitly.
- Keep Java compiler symbol binding as a separate future layer: the current graph does not infer variable receiver types, transitive inherited implementations, interface dispatch, runtime virtual dispatch, reflection, or external-library targets. The direct `super.method()` edge is limited to a unique declaration on the explicitly declared direct superclass; it does not imply runtime dispatch resolution.
- Bound syntax-tree node count and nesting depth.
- Keep static declarations separate from JaCoCo runtime coverage.

## Parser backend boundary

The package exposes `JavaParserBackend` and `parseJavaSource`. A backend must perform real Java grammar parsing and return the documented parser-neutral `JavaSyntaxNode` tree. The adapter deliberately does not use regular expressions or attempt to parse Java source heuristically.

The package includes a dependency-free Tree-sitter Java CST adapter (`createTreeSitterJavaBackend`). The Host package now owns the pinned `web-tree-sitter@0.26.11` runtime and `@2h2d/tree-sitter-wasms@0.2.1` grammar dependency, initializes and disposes the parser through its Cordis lifecycle, and bundles this private analysis package into the Host output. The Host exposes `POST /api/test-studio/projects/java-analysis`; it requires a previously authorized project workspace and accepts only explicitly selected workspace-relative Java paths. It returns parser-neutral declarations, call sites, diagnostics and a conservative call graph. File count, file size, aggregate source size, syntax node count, nesting depth and response size are bounded. The parser never executes project code or invokes a build tool.

The existing three-platform smoke workflow still validates the parser adapter in an isolated environment. A Host integration job has also been added to that workflow to run a frozen workspace install, Host TypeScript project build, Host bundle, and a Java WASM parse from the Host package dependency context on pushes to the Phase 20 branch. These checks have not yet completed for the latest integration commit. Final Electron packaged-runtime WASM loading is exercised by the `desktop-packaged-runtime` job: it builds an unsigned local macOS app directory and runs the existing packaged-runtime smoke against `app.asar`, including a real Java grammar load and parse. This gate must pass before Desktop packaging integration is considered complete.

## Usage

```ts
import { loadJavaSourceWorkspace, parseJavaSource } from '@ai-test-studio/java-analysis';
import type { JavaParserBackend } from '@ai-test-studio/java-analysis';

const workspace = await loadJavaSourceWorkspace('/selected/project', [
  'src/main/java/com/acme/PaymentController.java',
]);

// Supply a pinned Java grammar backend from the Host integration.
declare const javaParser: JavaParserBackend;
const parsed = workspace.sources.map(source => parseJavaSource(source, javaParser));
```

## Commands

```sh
pnpm --filter @ai-test-studio/java-analysis typecheck
pnpm --filter @ai-test-studio/java-analysis test
```


## Host API

The Host endpoint is available only after a project workspace has been explicitly authorized:

```http
POST /api/test-studio/projects/java-analysis
Content-Type: application/json

{
  "projectId": "payments",
  "paths": [
    "src/main/java/com/acme/PaymentController.java",
    "src/main/java/com/acme/PaymentService.java"
  ]
}
```

Paths are relative to the authorized workspace. The response distinguishes unresolved and ambiguous call edges from resolved candidates; this is conservative source analysis, not javac symbol binding or complete runtime call tracing.


## Desktop production dependency closure

The Desktop package-set roots are the `@deepseek-ai/dsh` CLI runtime and the private Desktop Host. The AI Test Studio client Host package must therefore be a production dependency of `@deepseek-ai/dsh`, not merely a workspace package or a Host build dependency. The CLI manifest now includes `@deepseek-ai/dsh-client-ui-test-studio`; the pinned pnpm lockfile is generated and committed by the Phase 20 workflow. The packaged-runtime smoke resolves and imports the actual AI Test Studio Host entry point from the packaged DSH runtime, then resolves `web-tree-sitter` and the Java grammar relative to that Host package and parses a Java fixture. This verifies that the plugin itself and its WASM runtime are present in the Desktop production dependency closure, rather than only proving an isolated grammar can load.
