# @ai-test-studio/java-analysis

Workspace-confined Java source ingestion and static-analysis primitives for AI Test Studio.

## Current API

```ts
import { loadJavaSourceWorkspace } from '@ai-test-studio/java-analysis';

const result = await loadJavaSourceWorkspace('/path/to/authorized/workspace', [
  'src/main/java/com/example/PaymentController.java',
  'src/main/java/com/example/PaymentService.java',
]);

// result.sources contains normalized paths, UTF-8 source text and byte lengths.
// result.diagnostics reports rejected paths, read errors and resource limits.
```

The caller must obtain the workspace root through the application's explicit directory-selection/authorization flow. The loader reads only explicitly selected `.java` files; it does not recursively scan arbitrary directories, invoke build tools, compile code, load classes or execute application code.

Default limits: 5,000 selected files, 1 MiB per file and 20 MiB aggregate source bytes. Callers may lower or raise these limits deliberately. Invalid paths, paths escaping the real workspace root, invalid UTF-8 and oversized inputs are reported as structured diagnostics.

The Java parser adapter and declaration/call-graph extraction are the next increments. No regex-based Java parser is used.

## Commands

- `pnpm --filter @ai-test-studio/java-analysis typecheck`
- `pnpm --filter @ai-test-studio/java-analysis test`
