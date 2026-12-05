---
description: "Manage local test projects, requirements, versioned scenarios, API environments, secure credentials, and Host-executed API workflows in the Test Studio workspace."
kind: "package-reference"
---

# AI Test Studio Client Plugin

English | [中文](README.zh.md)

## Summary

Use the Test Studio workspace to manage projects, link requirements to versioned scenarios, configure API environments and secure credentials, and run API workflows through the Desktop Host. Project assets and execution history persist outside Session history. API traffic remains subject to Host-owned network policy.

## Table of Contents

- [Use this package](#use-this-package)
- [Host routes](#host-routes)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The workspace provides local project planning and API test execution surfaces. It keeps test assets separate from Agent Session history and sends network requests through authenticated Host routes.

### When to choose it

Choose this workspace when you need project-scoped requirements, reviewable test scenarios, HAR or OpenAPI imports, environment variables, secure credentials, sequential API replay, and bounded execution history. Use the existing Harness UI and Agent runtime for model conversations; this plugin does not add a test-specific Agent or prompt.

### Network authorization

The Host reads the exact allowed origins from `AI_TEST_STUDIO_ALLOWED_ORIGINS`. HTTPS is the default. Set `AI_TEST_STUDIO_ALLOW_HTTP=true` only when an explicitly approved target requires HTTP. The replay engine continues to reject loopback, private, link-local, and special-purpose addresses.

## Host routes

- `GET /api/test-studio/projects` — list projects.
- `POST /api/test-studio/projects` — create or update a project.
- `POST /api/test-studio/projects/delete` — delete a project with no requirements or scenarios.
- `GET /api/test-studio/assets?projectId=<id>` — list one project's requirements and scenarios.
- `POST /api/test-studio/requirements` — create or update a requirement.
- `GET /api/test-studio/analysis/agents` — list live Harness model routes available for analysis.
- `POST /api/test-studio/requirements/analyze` — run an isolated requirement-analysis Agent using a selected live model route.
- `GET /api/test-studio/requirement-analyses?requirementId=<id>` — read versioned analysis history.
- `POST /api/test-studio/requirement-analyses/review` — approve or reject an analysis.
- `POST /api/test-studio/requirements/delete` — delete an unlinked requirement.
- `POST /api/test-studio/scenarios` — create or update a versioned scenario.
- `POST /api/test-studio/scenarios/delete` — delete a scenario.
- `POST /api/test-studio/replay` and `POST /api/test-studio/workflow` — execute API requests.
- `GET /api/test-studio/state` and `GET /api/test-studio/history?id=<id>` — read workspace state and redacted execution history.

## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host face owns durable domain access, credentials, and network execution. The Client face renders the project, requirement, scenario, and API workspaces. Project assets use the `ai_test_studio` domain rather than Session events.

Domain version 3 adds versioned requirement-analysis records alongside the project, requirement, and scenario tables. It accepts version 1 and 2 data; existing records remain readable and the new analysis table starts empty on older installations. The domain validates records at open and commits each write before updating in-memory state.

Saving an edited scenario increments its version and returns it to draft review status. A requirement cannot be deleted while a scenario references it. A project cannot be deleted while it contains requirements or scenarios.

</details>

## Further Exploration

- [API Import](../../test-studio/api-import/README.md) — convert HAR and OpenAPI 3 JSON documents into request assets.
- [API Replay](../../test-studio/api-replay/README.md) — execute sequential API workflows under Host-owned network policy.
- [Test Studio Domain](../../test-studio/domain/README.md) — shared project, requirement, scenario, and executor types.
- [Storage Domain](../../storage/storage-domain/README.md) — durable schema-validated records.

## Known Limitations and Deferred Work

- Markdown and TXT requirement files are split by level-two headings and bullet criteria. AI analysis now reuses a selected live Harness model route, persists versioned results, validates quoted evidence against the redacted requirement text, and supports review/rejection. PDF/Word parsing is not connected.
- Scenario records are editable drafts; AI test-case generation and conversion of reviewed test points into scenarios remain the next phase.
- Playwright recording and replay, k6/JMeter execution, Java/WAR analysis, and test-specific Agent/Skill orchestration are not implemented.
- The Reports and Extensions navigation entries remain placeholders; coverage stays unavailable without verified evidence.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
