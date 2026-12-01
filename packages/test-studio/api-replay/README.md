---
description: "Host-side HTTP API replay executor with origin allowlisting, request assertions, variable extraction, and bounded response handling."
kind: "package-reference"
---

# AI Test Studio API Replay

## Summary

The API Replay package provides a Host-side HTTP replay executor for API test workflows. It executes configured HTTP requests sequentially, supports scalar variable interpolation and restricted JSON-path extraction, and evaluates response status, header, and JSON assertions. Network access is constrained by a Host-provided Origin allowlist and explicit transport policy.

## Table of Contents

- [Current capabilities](#current-capabilities)
- [Request shape](#request-shape)
- [Boundaries](#boundaries)
- [Dev Note](#dev-note)

## Current capabilities

- HTTPS by default; HTTP requires explicit Host policy opt-in.
- Exact Origin allowlist, DNS resolution checks and pinned connection address.
- Rejects localhost, private/special-use addresses, URL userinfo and cross-origin redirects.
- Bounded timeout, redirects and response size; AbortSignal cancellation.
- Host-resolved secret references for request headers.
- Sequential request execution with scalar `${variable}` interpolation in URL, headers and body.
- Restricted JSON path extraction (`$.data.token`, `$.items[0].id`) for later requests.
- Status, response-header and JSON assertions. Supported operators: `equals`, `not_equals`, `contains`, `exists`, `greater_than`, `less_than`, `matches`.

## Request shape

Each `options.apiRequests` item accepts `id`, `method`, `url`, `headers`, `body`, `expectedStatus`, optional `assertions`, and optional `extract`. A secret header is represented as `{ "$secret": "credential-id" }`; the Host resolves it. A later request can use `${accessToken}` after a prior request extracts `{ name: "accessToken", path: "$.data.token" }`.

## Boundaries

- Allowlist and HTTP policy are supplied by the Host, never by Renderer input.
- Private/internal network access remains denied by default. A separately reviewed explicit private-network authorization policy is still required for enterprise intranet testing.
- JSON path is intentionally restricted and does not evaluate expressions or JavaScript.
- Regex assertions reject common nested-quantifier/backreference forms; they are not a substitute for a dedicated RE2 engine.
- Electron IPC registration, persistent environment management, artifact storage and the API editor are not yet integrated.

## Dev Note

Keep network execution in the Host process. Changes to URL validation, DNS pinning, redirect handling, secret resolution, or private-network policy should be reviewed as security-sensitive changes and covered by focused regression tests.
