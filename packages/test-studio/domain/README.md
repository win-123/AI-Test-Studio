---
description: "Engine-neutral domain contracts for AI Test Studio projects, scenarios, execution events, artifacts, and executor lifecycles."
kind: "package-reference"
---

# AI Test Studio Domain

## Summary

The Domain package defines shared, engine-neutral contracts used by the AI Test Studio product modules. It models projects, requirements, scenarios, environments, assets, executions and artifacts; standardizes the `TestExecutor` lifecycle; and validates scenario shape and legal execution status transitions. It contains contracts and validation rather than concrete process, filesystem, secret-decryption or network adapters.

## Table of Contents

- [Responsibilities](#responsibilities)
- [Executor lifecycle](#executor-lifecycle)
- [Coverage rule](#coverage-rule)
- [Status](#status)
- [Dev Note](#dev-note)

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

## Dev Note

Keep this package engine-neutral and limited to domain contracts and validation. Put process execution, filesystem access, secret resolution/decryption, and network I/O in trusted Host adapters. Changes to status transitions, artifact path constraints, secret-reference handling, or coverage semantics should include focused regression tests; never treat an LLM estimate as evidence-backed requirement coverage.
