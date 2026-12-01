# AI Test Studio Domain

Shared, engine-neutral contracts used by the AI Test Studio product modules.

## Responsibilities

- Define project, requirement, scenario, environment, asset, execution and artifact records.
- Keep secrets as references (`SecretReference`) rather than plaintext values.
- Define a single `TestExecutor` lifecycle for UI, API and performance engines.
- Validate scenario shape and legal execution status transitions.

## Executor lifecycle

1. `validate(input)` checks that the scenario and environment are supported.
2. `prepare(input, signal)` resolves a bounded working directory and prepares execution metadata.
3. `execute(prepared, signal)` streams ordered `ExecutionEvent` records.
4. `cancel(executionId)` requests cancellation.
5. `collectArtifacts(executionId)` returns only validated, workspace-relative artifacts.

The domain package does not spawn processes, access the filesystem, decrypt secrets, or make network requests. Those operations belong to trusted Host adapters. An executor must never build a shell command by concatenating user-controlled strings.

## Coverage rule

`RequirementCoverage.coverageRatio` is nullable. It remains `null` until backed by traceable evidence; an LLM-generated estimate is not coverage evidence.

## Status

Contract foundation only. No concrete Playwright, HTTP, k6 or JMeter executor is registered yet.
