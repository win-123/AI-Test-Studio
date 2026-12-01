# Repair notes

This archive contains targeted repairs to the API replay and AI Test Studio Host source files:

- `packages/test-studio/api-replay/src/replay.ts`: removed the async Promise executor, moved DNS resolution before the Promise executor, and replaced the deprecated DNS `verbatim` option with `order: 'verbatim'`.
- `packages/test-studio/api-replay/src/executor.ts`: removed unnecessary `async` modifiers from Promise-returning methods while preserving their Promise contracts.
- `packages/client/ui-test-studio/src/index.ts`: removed an unnecessary async wrapper from the synchronous Host policy provider while preserving its Promise contract.

Validation: the three edited TypeScript files parse without syntax diagnostics. Full typecheck/lint could not be run in this environment: the archive does not include `node_modules`, pnpm could not be fetched, and the available Node.js runtime is v22.16.0 while this repository declares Node.js `^24.22.3 || >=26.13.1`. Therefore this archive is a targeted repair, not a verified resolution of every diagnostic in the previously reported 788-error run.
