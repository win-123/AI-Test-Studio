---
description: "Manage API test environments and secrets, replay individual HTTP requests, and run sequential API workflows with assertions and redacted execution history."
kind: "package-reference"
---

# AI Test Studio Client Plugin

The Host face exposes authenticated API test routes. HTTP requests are executed only by the Desktop Host and remain subject to the Host-owned origin policy (`AI_TEST_STUDIO_ALLOWED_ORIGINS`, with HTTP disabled unless `AI_TEST_STUDIO_ALLOW_HTTP=true`). Private, loopback, link-local and special-purpose destinations remain blocked by the API replay engine.

## Summary

Manage API test environments, store credentials without exposing secret material to the Renderer, and replay HTTP requests from the Desktop Host. Run sequential workflows with variable interpolation, response assertions, and extraction of values for later steps. Execution history is bounded and redacted before persistence. Network access remains subject to the Host-owned origin policy.

## Table of Contents

- [Summary](#summary)
- [Phase 7](#phase-7)
- [Project planning](#project-planning)
- [Host routes](#host-routes)
- [Workflow format](#workflow-format)
- [Dev Note](#dev-note)

-----

## Phase 7

- Environment records and execution history use Harness `ctx.storageDomain` (`ai_test_studio`, per-record JSON backend); they do not enter Session history or the credential store.
- Secret values are stored as `api-key` records through Harness `ctx.credentials`. The Renderer receives only secret IDs and labels; secret material is resolved inside Host immediately before execution.
- API workflows run sequentially through the existing `ApiReplayExecutor`, including variable interpolation, secret references, JSONPath extraction, response assertions, progress events and cancellation on request disconnect.
- Execution history retains a bounded set of redacted events. Response bodies are truncated before persistence; secret-like response fields and sensitive assertion paths are redacted.

## Project planning

The workspace stores projects, requirements, and test scenarios in the `ai_test_studio` domain. Domain format version 2 adds the `projects`, `requirements`, and `scenarios` tables and accepts version 1 data because the existing environment, secret, and execution record schemas remain unchanged. Project assets are saved independently of Session history.

The Requirements and Test Cases views support creating, editing, listing, and deleting records. A requirement cannot be deleted while a scenario references it. A project cannot be deleted while it contains requirements or scenarios. Saving an edited scenario increments its version and returns it to draft review status. Test steps are structured JSON and are validated before persistence.

## Host routes

- `GET /api/test-studio/state` — project, environment, secret metadata, and recent execution summaries.
- `GET /api/test-studio/projects` — list projects.
- `POST /api/test-studio/projects` — create or update a project.
- `POST /api/test-studio/projects/delete` — delete an empty project.
- `GET /api/test-studio/assets?projectId=<project-id>` — list one project's requirements and scenarios.
- `POST /api/test-studio/requirements` — create or update a requirement.
- `POST /api/test-studio/requirements/delete` — delete an unlinked requirement.
- `POST /api/test-studio/scenarios` — create or update a test scenario.
- `POST /api/test-studio/scenarios/delete` — delete a scenario.
- `POST /api/test-studio/environments` — create or update an environment.
- `POST /api/test-studio/environments/delete` — delete an environment by ID.
- `POST /api/test-studio/secrets` — save a secret to the Harness credential provider.
- `POST /api/test-studio/secrets/delete` — delete a secret by ID.
- `POST /api/test-studio/replay` — execute one request.
- `POST /api/test-studio/workflow` — execute a sequence of 1–100 API steps.
- `GET /api/test-studio/history?id=<execution-id>` — read one redacted execution's event details.

The fetch transport supports GET/HEAD/POST only; mutation routes therefore use POST even for delete operations.

## Workflow format

Each step accepts `id`, `method`, `url`, optional `headers`, `body`, `expectedStatus`, `assertions` and `extract`. Header values may be strings or `{ "$secret": "secret-id" }`. Environment variables may be scalars or secret references. `${variable}` interpolation is supported in URL, headers and body. Use `${baseUrl}` for the saved environment base URL.

Assertions use `source: "status" | "header" | "json"`, an optional `path`, an operator supported by `api-replay`, and an optional `expected`. Extractions use `{ "name": "token", "path": "$.data.token" }` and become available to later steps as `${token}`.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Keep request execution and credential resolution in the Desktop Host. The Renderer should receive only secret identifiers and labels. Preserve the origin policy and redaction boundaries when extending replay or workflow behavior.

</details>
