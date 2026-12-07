# Phase 18: Project-linked API execution reports

## Durable schema

The `ai_test_studio` domain advances to version 6. API execution records gain optional `projectId`, `scenarioId`, and `scenarioVersion` fields. The fields are optional so existing v1-v5 workspaces and historical execution records remain readable.

## API workflow association

`POST /api/test-studio/workflow` accepts optional `projectId` and `scenarioId` values.

- A supplied project ID must resolve to a stored project.
- A supplied scenario ID must resolve to an approved API or mixed scenario.
- When both are supplied, the scenario must belong to that project.
- When only a scenario is supplied, its project association is used.
- The Host persists the validated project/scenario references with the API execution summary.
- Workflows without a project selection remain supported but are not attributed to a project.

The API workbench exposes a project selector. Project selection is optional to preserve the existing quick-run workflow.

## Unified report center

The project report endpoint now includes API workflow runs whose persisted `projectId` matches the requested project. API entries include scenario ID/version when available, status, duration, total/passed/failed counts, and the run message.

Older API records without a project reference remain visible in API execution history but are not retroactively assigned to a project. This avoids false attribution. Existing UI and performance report formats are unchanged.

## Compatibility and safety

- Schema version 6 declares v1-v5 as compatible.
- Project and scenario references are validated in the Host before execution.
- Scenario association requires an approved API or mixed scenario.
- A mismatched project/scenario pair is rejected with HTTP 409.
- No credentials or raw request/response payloads are added to the unified report summary.
