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
- Keep Java compiler symbol binding as a separate future layer: the current graph does not infer variable receiver types, inherited implementations, interface dispatch, reflection, or external-library targets. Captured superclass/interface relations are metadata only and are not yet used to infer inherited call targets.
- Bound syntax-tree node count and nesting depth.
- Keep static declarations separate from JaCoCo runtime coverage.

## Parser backend boundary

The package exposes `JavaParserBackend` and `parseJavaSource`. A backend must perform real Java grammar parsing and return the documented parser-neutral `JavaSyntaxNode` tree. The adapter deliberately does not use regular expressions or attempt to parse Java source heuristically.

The package now includes a dependency-free Tree-sitter Java CST adapter (`createTreeSitterJavaBackend`). The Host supplies an initialized web-tree-sitter-compatible parser and owns WASM loading/disposal; the adapter maps the Java grammar root, declarations, imports, annotations, method calls, object creation, and multi-variable fields into the parser-neutral contract. The package does not yet bundle the grammar/runtime or initialize WASM itself. The selected candidate is `@2h2d/tree-sitter-wasms@0.2.1` with `web-tree-sitter@0.26.11`, but the dependency is intentionally not pinned until its published tarball, runtime loading, Electron packaging, and CI are verified.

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
