# @ai-test-studio/java-coverage

JaCoCo XML import and Java runtime-coverage analysis primitives.

## Usage

```ts
import { importJaCoCoXml } from '@ai-test-studio/java-coverage';

const report = importJaCoCoXml(jacocoXml, {
  maxBytes: 20 * 1024 * 1024,
});

console.log(report.totals.lines?.percentage);
console.log(report.uncovered.methods);
console.log(report.uncovered.lines);
console.log(report.uncovered.branches);
```

The importer accepts JaCoCo XML text and does not read files, execute Java, extract WAR archives, or access the network. The caller owns file selection and workspace authorization.

## Data semantics

- Coverage percentages are based on JaCoCo's missed/covered counters.
- A counter with no executable elements has `percentage: null`; it is not treated as 0% or 100%.
- Line and branch locations are read from JaCoCo `sourcefile` nodes.
- When multiple classes share one source file, line locations are not arbitrarily assigned to one class.
- Branch locations report missed branch counts at a source line; they do not imply that a particular test caused the miss.

## Input safety

- DTD and custom entity declarations are rejected.
- Malformed XML, invalid counters, and oversized reports are rejected.
- The default UTF-8 input limit is 20 MiB and can be changed through `maxBytes`.

## Commands

- `pnpm --filter @ai-test-studio/java-coverage typecheck`
- `pnpm --filter @ai-test-studio/java-coverage test`

This package reports runtime coverage only from imported JaCoCo instrumentation output. Static Java/WAR inspection must remain a separate analysis capability and must not be presented as execution coverage.
