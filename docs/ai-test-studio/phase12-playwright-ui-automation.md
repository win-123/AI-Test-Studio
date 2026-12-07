# Phase 12 — Playwright UI Automation

Status: implementation in progress
Base: PR #31 head `02f6070eddf602a67513a728f0ea02cd46d4ab58`
Branch: `codex/phase12-playwright-ui-automation`

## Goal

Deliver a real, local-first UI automation path in AI Test Studio: reviewed test scenarios can be turned into editable browser steps, executed against an explicitly authorized origin, and replayed with durable evidence. This phase must not depend on Blacksmith CI variables or the external DeepSeek API secret.

## Existing Harness capability and integration boundary

DeepSeek Harness already provides an experimental Playwright MCP browser provider
(`@deepseek-ai/dsh-experimental-browser-use-playwright-mcp`) through its browser-use
subsystem. Reuse it for agent-driven browser exploration and interactive assistance.
Do not duplicate its MCP client, per-Session browser lifecycle, or tool discovery.

The MCP provider is not, by itself, a durable deterministic test-runner contract.
AI Test Studio still needs a Test Executor boundary for repeatable runs, cancellation,
versioned assets, and evidence persistence. Keep that executor independent from
Agent/Session history and do not make the UI depend directly on MCP tool names.

## Scope and delivery order

### 12.1 — UI asset model and executor contract

- Add versioned UI automation assets linked to project, requirement, and reviewed scenario IDs.
- Define a strict, bounded step schema for navigation, locator actions, assertions,
  waits, and screenshots. Reject unknown step kinds.
- Define executor input/output and lifecycle states: queued, running, passed, failed,
  cancelled, and error.
- Persist executor identity/version, scenario version, environment reference,
  timestamps, duration, summary, and bounded event history.
- Keep secrets as references; redact headers, cookies, tokens, passwords, and
  sensitive query values from logs and artifacts.

### 12.2 — Local Playwright executor

- Run in the Host process with a dedicated executor adapter; do not execute browser
  code in the renderer.
- Use a pinned Playwright runtime and a user-selected browser installation or
  managed local browser. Report missing runtime/browser prerequisites clearly.
- Enforce workspace-only artifact paths, explicit origin allowlists, redirect
  origin checks, request timeouts, response/body limits, and private-network policy.
- Support cooperative cancellation and ensure browser/context cleanup on success,
  failure, timeout, and cancellation.
- Never evaluate arbitrary shell commands from generated test content.

### 12.3 — Recording and AI-assisted generation

- Provide a real browser recording workflow that captures user actions and produces
  editable structured steps; do not label screenshots or an AI-authored guess as
  a recording.
- Reuse Harness Playwright MCP for agent-assisted exploration where appropriate.
- Generate drafts only from approved scenarios and captured page evidence.
- Preserve scenario/requirement references and evidence on every generated step;
  unknown selectors or ambiguous actions must remain reviewable, not silently guessed.
- Require human review before promoting a generated draft to an executable version.

### 12.4 — Replay, evidence, and UI

- Add start, inspect, cancel, and replay actions to the UI Automation workspace.
- Persist structured logs and attach screenshots, Playwright trace, and (when enabled)
  video under a run-scoped artifact directory.
- Expose artifact metadata and safe local links; never persist raw credentials.
- Show actual execution counts only. Do not fabricate pass rate or coverage when no
  real run evidence exists.


## Implementation status

### Completed in the Phase 12 branch

- Strict UI step and asset schemas, including versioned asset identity and scenario-version pinning.
- Immutable asset revision writes, optimistic version checks, and review-state revisions.
- Host APIs for listing and inspecting asset revisions, saving drafts, and reviewing revisions.
- Domain v5 adds durable UI run records; v1-v4 compatibility is retained, including legacy v4 assets without the newer `assetId`.
- Pinned Playwright 1.61.1 dependency and a Host-only local executor for navigation, locator actions, assertions, waits, screenshots, and cancellation.
- Exact-origin checks apply to browser requests and WebSockets. HTTP is denied unless `AI_TEST_STUDIO_ALLOW_HTTP=true`; the configured origin must also be present in `AI_TEST_STUDIO_ALLOWED_ORIGINS`. DNS resolution blocks private/reserved addresses by default; explicitly approved intranet testing additionally requires `AI_TEST_STUDIO_ALLOW_PRIVATE_NETWORK=true`. DNS is still resolved by Chromium after the preflight, so OS/network egress controls remain necessary against DNS rebinding.
- Sensitive UI fill steps use references to the existing Host credential vault; plaintext values are rejected for password/token/OTP-like locators. Secret values never enter the asset or run event log, and screenshots mask common sensitive fields.
- Run history and detail APIs persist summaries, bounded events, and workspace-relative evidence paths.
- The UI can select a project workspace through the Desktop native directory picker; Host canonicalizes the selected directory and persists it on the project.
- Harness-agent AI step generation is available only from an approved UI scenario; it currently uses scenario text and a user instruction (not captured page evidence). Generated JSON is schema-validated and every generated navigation URL must match the Host origin allowlist before it is returned as an editable draft.
- The UI now supports project/scenario selection, JSON step editing, draft version creation, review promotion, approved-version execution, cancellation, and run-history summaries.
- A visible local Chromium recording workflow now captures navigation, semantic clicks, text/select changes, and checkbox actions. It returns editable Playwright steps to the UI editor; recording values is opt-in and defaults off, while password/OTP/token-like fields are always excluded. URL query strings and fragments are stripped from recorded navigation steps to avoid persisting bearer tokens or session values; users can add safe required parameters manually.
- Opt-in local fixture and redirect-denial Playwright integration tests have been added.
- Project/scenario deletion is blocked while UI automation revisions still reference them.

### Still pending before 12.2 acceptance

- Automatic browser installation is not included. The UI now checks whether the pinned Chromium executable exists and shows the setup command; install Chromium with `pnpm --filter @deepseek-ai/dsh-client-ui-test-studio exec playwright install chromium`.
- A deeper DNS-pinning/egress-proxy design for environments where DNS rebinding is in scope.
- Run the opt-in fixture suite with `TEST_UI_AUTOMATION_BROWSER=1 pnpm exec vitest run packages/client/ui-test-studio/tests/ui-automation.executor.integration.spec.ts` after Chromium is installed. This has not yet been executed on macOS; Windows CI coverage is also pending.
- No Playwright browser run, typecheck, lint, or build has yet been verified for this branch.
- Video capture is not implemented. Trace ZIP capture is available only after an explicit per-run UI opt-in; DOM snapshots and screenshots are disabled in trace collection, but network metadata may still be present. Trace files are downloaded through a bounded Host endpoint and resolved inside the authorized workspace. Run detail UI now displays persisted redacted step events. Run history now opens persisted, redacted step events alongside screenshot and trace evidence.

### Still pending in 12.3/12.4

- Recording-time page evidence (before/after screenshots), improved locator disambiguation, and browser popup handling (12.3).
- Video capture and deeper run analytics (12.4).

## Security and compatibility invariants

- Mac local execution is the first supported acceptance target; preserve Windows
  compatibility in the executor contract and CI matrix.
- Renderer never receives raw secret values. Resolve credentials in Host only.
- Browser navigation and redirects must remain inside user-authorized origins.
- Treat page text, DOM content, downloaded files, and model output as untrusted data.
- Do not weaken existing API replay DNS, redirect, credential, or workspace protections.
- Keep existing Harness browser providers optional; AI Test Studio must remain usable
  when the Playwright MCP provider is not installed.

## Acceptance gates

1. Schema tests cover valid steps, invalid kinds, oversized input, unknown fields,
   secret references, and backward-compatible domain opening.
2. Host tests cover origin denial, redirect denial, private-network denial,
   path traversal, redaction, timeout, cancellation, and cleanup.
3. A local fixture web app is exercised by a real Playwright browser run on macOS.
4. A recorded flow can be edited, saved, replayed, and linked to its originating
   scenario and requirement.
5. A failed assertion produces a failed run with useful logs and screenshot/trace
   evidence; a cancelled run is persisted as cancelled.
6. Keyless typecheck, lint, unit tests, and local build pass. External API tests are
   not a prerequisite.
7. PR #31 remains separate and unmerged until its own CI acceptance is complete.

## Explicit non-goals for this phase

- k6/JMeter/Locust performance execution.
- Java source/WAR/class-bytecode white-box analysis.
- Cross-machine hosted execution or a cloud test grid.
- Automatic production-site testing without explicit origin authorization.
