# Phase 28 — JaCoCo XML parser hardening

## Scope

Harden the existing local JaCoCo XML importer before imported counters become durable project evidence.

## Changes

- Keep the existing 20 MiB default input limit and add hard limits of 500,000 XML elements and 128 nested elements.
- Require exactly one document element and require it to be the JaCoCo `report` root.
- Reject duplicate XML attributes, unknown/malformed entity references, invalid XML character references, and non-whitespace CDATA content.
- Validate XML comment delimiters; accept only a well-formed XML 1.0/1.1 declaration at byte zero and reject other or misplaced processing instructions.
- Reject CDATA outside the report root and malformed closing-tag syntax.
- Reject duplicate aggregate counter types within one report element.
- Require both `missed` and `covered` on every counter; reject unsafe counter and aggregate arithmetic.
- Continue reading only direct child counters for each report/package/class/method/source-file scope. Nested counters are not silently promoted into parent totals.
- Verify report counters against direct package aggregates, package counters against direct class aggregates, and package LINE counters against direct source-file aggregates. Do not sum class LINE counters because multiple classes can map to the same source line; source-file counters are the authoritative package-level line aggregation. Nested JaCoCo report groups are traversed and each group is checked against its direct child groups/packages before their packages are flattened into the workbench model.
- Add adversarial parser tests for malformed attributes/entities, extra roots, missing/duplicate counters, overflow, depth limits, and direct-child aggregate behavior. Include valid reports without source debug metadata, empty packages, and source files without line entries so absent coverage data remains unavailable rather than fabricated.

## Security and data semantics

The parser remains dependency-free and does not resolve external entities or process DTD declarations. The browser UI still enforces the 20 MiB file cap. The parser's node/depth limits are additional structural bounds, not a substitute for file-size limits.

Counter validation establishes structural and arithmetic consistency only. It does not prove that a JaCoCo report came from a trusted build or that it corresponds to a particular API execution.

## Validation

CI is the source of truth for package typecheck, tests, and the stacked PR build. No local test execution is claimed by this change.
