# AI Test Studio — Phase 6

## Delivered

1. Added an API workspace in the Test Studio UI:
   - HAR 1.2 file import through the existing redacting importer.
   - Request list and request selection.
   - Method, URL, headers, body, and expected-status editing.
   - Run action and response/status display.
2. Added the Host-side authenticated route `POST /api/test-studio/replay` through Harness `connection.fetch`.
3. The Host route validates request shape and size, runs `replayHttpRequest` inside the Host process, and returns `Cache-Control: no-store` responses.
4. Network policy is Host-owned and read only from the Desktop Host environment:
   - `AI_TEST_STUDIO_ALLOWED_ORIGINS`: comma-separated exact origins.
   - `AI_TEST_STUDIO_ALLOW_HTTP=true`: explicit HTTP opt-in; HTTPS is the default.
   - Empty allowlist disables replay.
5. The Host route redacts common credential-like JSON fields and token-like text in response bodies before returning them to the Renderer.
6. Added package dependencies, TypeScript project references, lockfile workspace links, and package README.

## Security boundary

- Renderer cannot submit or override the Host allowlist.
- Requests execute in the authenticated Harness Host route, not by direct browser `fetch` to arbitrary target URLs.
- Existing replay policy still rejects loopback, private, link-local, and special-use addresses, even if an origin appears in the allowlist.
- HAR credential fields remain redacted. The current editor does not persist secrets and does not yet integrate the Harness secure credential vault.
- The route supports one request at a time. The multi-step API workflow and extraction/variable chain from Phase 5 are not yet exposed through this UI route.

## Verification

- TypeScript syntax transpilation: passed for Host route and React page.
- HAR importer smoke: sensitive query/header values are redacted.
- Replay policy smoke: HTTP rejected by default; loopback IP rejected.
- `pnpm-lock.yaml` parsed successfully as YAML.
- Full TypeScript project build, Vitest, Electron startup, and live network request were not run. This environment has no workspace `node_modules`, uses Node 22.16.0 while the repository requires Node `^24.22.3 || >=26.13.1`, and does not have pnpm installed.

## Mac configuration

After installing the repository's required Node and pnpm versions, configure the Host environment before launching the desktop app, for example:

```sh
export AI_TEST_STUDIO_ALLOWED_ORIGINS='https://api.example.test'
# Optional, only for an explicitly approved HTTP target:
# export AI_TEST_STUDIO_ALLOW_HTTP=true
pnpm install
pnpm exec tsc -b packages/client/ui-test-studio/tsconfig.json
pnpm --filter @deepseek-ai/dsh-client-ui-test-studio bundle
pnpm start:desktop
```

The desktop launch profile must inherit these environment variables. Do not put target allowlists in Renderer settings. Internal/private network support is intentionally not enabled in this phase; it needs a separate explicit approval model and DNS/IP policy.
