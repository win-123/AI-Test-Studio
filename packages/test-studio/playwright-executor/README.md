---
description: "Host-side Playwright executor with validated UI steps, cancellation, screenshots and trace artifacts."
kind: "package-reference"
---

# AI Test Studio Playwright Executor

## Summary

This package adapts reviewed UI test scenarios to the shared `TestExecutor` contract. It is engine-neutral at the package boundary: the Desktop Host injects a Playwright-backed browser session factory and an artifact writer. The package itself does not launch a shell, accept arbitrary browser executable paths, or let Renderer control browser launch flags.

## Supported steps

- `navigate`: absolute HTTP(S) URL only; embedded URL credentials and non-web schemes are rejected.
- `click`, `fill`, `select`: use bounded selector strings and per-step timeouts.
- `wait`: bounded delay.
- `assert`: `exists`, `visible`, `equals`, and `contains` against locator state/text.

The executor rejects unsupported step kinds, duplicate step IDs, invalid selectors, oversized step lists and out-of-range timeouts before browser launch. It does not evaluate JavaScript from test data.

## Host integration contract

The Host supplies:
- `launch()`: launches an isolated browser context using the installed Playwright runtime and approved browser configuration. The adapter MUST enforce the Host egress policy for every browser request, including redirects, subresources, frames, popups, WebSockets and downloads; top-level navigation preflight alone is insufficient.
- `assertNavigationAllowed()`: performs an additional Host-owned top-level navigation preflight.
- `shouldCaptureScreenshot()`: default-deny policy decision for each screenshot. Do not capture after secret entry unless the Host has an explicit redaction strategy.
- `saveArtifact()`: validates and stores screenshot/trace bytes under the execution's authorized artifact directory, returning a relative `ArtifactRef`. Trace files can contain request/response data; store them as sensitive local artifacts and do not expose raw contents to Renderer.

The Host must enforce approved navigation origins and DNS/IP egress policy before each navigation. This package validates URL syntax and scheme only; it is not a substitute for the Host network policy. Never use a renderer-controlled URL allowlist.

## Artifacts and cancellation

Screenshots are captured only when the Host's `shouldCaptureScreenshot()` policy explicitly approves the step. If tracing is enabled by the Host session, the executor stores the trace archive when the session closes normally. Cancellation aborts the execution and requests browser shutdown. Artifact persistence and path validation remain Host responsibilities.

## Limitations

- The structural browser interfaces must be implemented by an adapter around Playwright's BrowserContext/Page/Locator APIs; no Playwright dependency is loaded by this package.
- Video recording, browser recording UI, generated-script editing, visual diffing and desktop IPC integration are subsequent integration tasks.
- Screenshot capture is best-effort and failures are emitted as warnings; they do not silently change the test assertion result.
