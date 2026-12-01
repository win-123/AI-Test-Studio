# AI Test Studio Client Plugin

The Host face exposes authenticated API test routes. HTTP requests are executed only by the Desktop Host and remain subject to the Host-owned origin policy (`AI_TEST_STUDIO_ALLOWED_ORIGINS`, with HTTP disabled unless `AI_TEST_STUDIO_ALLOW_HTTP=true`). Private, loopback, link-local and special-purpose destinations remain blocked by the API replay engine.

## Phase 7

- Environment records and execution history use Harness `ctx.storageDomain` (`ai_test_studio`, per-record JSON backend); they do not enter Session history or the credential store.
- Secret values are stored as `api-key` records through Harness `ctx.credentials`. The Renderer receives only secret IDs and labels; secret material is resolved inside Host immediately before execution.
- API workflows run sequentially through the existing `ApiReplayExecutor`, including variable interpolation, secret references, JSONPath extraction, response assertions, progress events and cancellation on request disconnect.
- Execution history retains a bounded set of redacted events. Response bodies are truncated before persistence; secret-like response fields and sensitive assertion paths are redacted.

## Host routes

- `GET /api/test-studio/state` — environment and secret metadata plus recent execution summaries.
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
