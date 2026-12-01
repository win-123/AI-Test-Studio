# AI Test Studio — Phase 7 Development Report

Date: 2026-11-30
Base: `AI-Test-Studio-phase6.zip`

## 1. Phase 7 implementation

Phase 7 connects the API workflow engine implemented in Phase 5 to the Desktop Host and completes the first usable environment / credentials / workflow / execution-history loop.

### Environment management

- Added `packages/client/ui-test-studio/src/domain-store.ts`.
- Declared the `ai_test_studio` schema-validated storage domain with per-record layout.
- Environment records support name, Base URL, ordinary variables and `$secret` references.
- Added create/update/delete Host routes and environment selection in the API workspace.
- Domain records are stored through Harness `ctx.storageDomain` and the existing JSON backend under the Harness storage root. They do not enter Session history or the credential store.

### Secure credentials

- Secret values are stored as Harness `api-key` credential records through `ctx.credentials`.
- The domain stores only secret ID, display name and update time.
- Renderer receives secret metadata only; secret values are never returned by the Host routes.
- Workflow headers support `{ "$secret": "secret-id" }`; the request editor also accepts `{{secret:secret-id}}` as a convenience marker.
- Environment variables may reference secrets and are resolved in the Host immediately before interpolation.
- Added secret save/delete UI and Host routes.

### Multi-request API workflow

- Added `POST /api/test-studio/workflow`.
- Runs 1–100 API steps sequentially through the existing `ApiReplayExecutor`.
- Connects saved environment variables and Base URL to URL / Header / Body `${variable}` interpolation.
- Resolves secret references only in Host.
- Exposes existing JSONPath response extraction, request chaining and response assertions to the Desktop workflow UI.
- Retains the single-request `/api/test-studio/replay` route for backward compatibility.
- A cancelled client request aborts the Host executor; the UI now has a workflow cancel action.

### Execution history

- Stores execution summaries and redacted event details in the `ai_test_studio` domain.
- Adds recent-history list and per-run detail route / UI.
- Retains at most 50 execution records and at most 150 selected events per record.
- Excludes repetitive log/progress events from durable detail records; keeps status, assertion, error and finished events.
- Truncates response bodies before persistence and redacts sensitive response fields, response headers and assertion paths.

## 2. Host security boundaries retained

- Network requests execute in the Desktop Host, never directly from Renderer.
- Origin allowlist remains Host-owned through `AI_TEST_STUDIO_ALLOWED_ORIGINS`.
- HTTPS remains the default; HTTP requires `AI_TEST_STUDIO_ALLOW_HTTP=true`.
- The replay engine continues to reject localhost, loopback, private, link-local and special-purpose IP ranges, URL userinfo and cross-origin redirects.
- No user-provided workflow field can expand the Host network allowlist.
- Credential values are resolved immediately before use and are not copied into execution events.

## 3. Files changed

- `packages/client/ui-test-studio/src/index.ts`
- `packages/client/ui-test-studio/src/domain-store.ts` (new)
- `packages/client/ui-test-studio/src/client/TestStudioPage.tsx`
- `packages/client/ui-test-studio/src/client/TestStudioPage.module.css`
- `packages/client/ui-test-studio/package.json`
- `packages/client/ui-test-studio/tsconfig.host.json`
- `packages/client/ui-test-studio/README.md`
- `packages/client/ui-test-studio/tests/domain-store.spec.ts` (new)
- `packages/test-studio/api-replay/src/executor.ts`
- `packages/test-studio/api-replay/package.json`
- `packages/test-studio/api-replay/tests/executor.spec.ts` (new)
- `pnpm-lock.yaml`

## 4. Verification performed

Passed:

- Targeted strict TypeScript check for `api-replay` source using TypeScript 5.8.3 and the workspace domain source.
- Targeted Host-face TypeScript check against the archived Harness declaration files; the local check used a minimal Zod declaration stub because workspace dependencies are not installed.
- Targeted UI TypeScript check using minimal React / JSX declaration stubs because React workspace dependencies are not installed.
- TypeScript transpilation syntax checks for all changed TypeScript / TSX files and new test files.
- API replay Node smoke test: variable interpolation, restricted JSONPath, assertion evaluation, Host-side environment secret resolution, no secret value in execution events, and deny-by-default network policy.
- `pnpm-lock.yaml` YAML parsing and `packages/client/ui-test-studio` package / lockfile importer dependency consistency.

Not run:

- Vitest unit tests (Vitest is not installed in this container).
- Full workspace `pnpm typecheck`, lint, Web build, Electron build / package, Desktop startup or Host-route integration tests.
- Real external business API calls. No target origin or business authorization was supplied for a live test.

Reason: the available container has Node `v22.16.0`, npm `10.9.2`, global TypeScript `5.8.3`, and no pnpm or installed workspace dependencies. The repository requires Node `^24.22.3 || >=26.13.1`, pnpm `11.28.5`, and TypeScript `^6.0.3`. Therefore the targeted checks above must not be represented as a completed full workspace build.

## 5. Remaining acceptance work

1. On a supported Mac development environment, use the repository-declared Node / pnpm versions, install dependencies, and regenerate / verify the lockfile if needed.
2. Run `pnpm typecheck`, relevant Vitest suites, `pnpm build:web`, and `pnpm dev:desktop`.
3. Verify domain persistence across Desktop restart and credential persistence through the configured Harness credential provider.
4. Verify a controlled, user-authorized public HTTPS API workflow with at least two chained requests, a secret header, one JSON extraction and one assertion.
5. Validate cancel behavior, response redaction and history retention in the real Electron Host.

Private / internal network authorization remains intentionally out of scope: the existing SSRF protections are not weakened in Phase 7. OpenAPI import, project-level test asset persistence and broader execution-center integration remain subsequent work.
