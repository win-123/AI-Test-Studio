# Phase 13 — Performance Testing

Status: 13.1 model and 13.2/13.3 script-generation foundation in progress.
Branch: `codex/phase13-performance-testing`
Base: Phase 12 PR #33 head `d179855c867b6d5e8ac9103b5196ead31c326c14`

## Goals

Add local-first performance testing without weakening the existing Host-owned execution, network, workspace and secret boundaries.

## Delivery slices

### 13.1 — Engine-neutral model and validation
- Define performance scenario, HTTP request, load profile and threshold models.
- Validate bounded VU counts, durations, methods, URLs, unique request IDs and restricted headers.
- Keep secret material out of generated assets; secret references are metadata only.

### 13.2 — k6 script generation
- Generate editable JavaScript from reviewed API request assets.
- Preserve status checks and supported thresholds.
- Never interpolate secret material into generated source.

### 13.3 — JMeter plan generation
- Generate JMX with thread group, HTTP samplers, safe headers and expected-status assertions.
- Explicitly warn where a JMeter feature is not represented rather than silently dropping semantics.

### 13.4 — Host execution adapters (not implemented yet)
- Resolve k6/JMeter binary paths only from user-approved runtime configuration.
- Never execute generated shell strings; use fixed executable paths and argument arrays.
- Require explicit origin allowlist and network policy before any load run.
- Apply strict maximum VUs, duration, response size, process timeout and cancellation.
- Default to a dry-run/preview; no load test is launched automatically.

### 13.5 — Metrics and reports (not implemented yet)
- Normalize samples into latency percentiles, throughput, error rate and threshold outcomes.
- Preserve raw output only as a bounded local artifact with redaction.

## Security and correctness notes

- This first generator is a script-generation layer, not a performance execution engine.
- Secret references are deliberately omitted from emitted k6/JMX source; runtime adapters must inject them through protected environment/property channels.
- k6 and JMeter semantics differ. The JMeter generator currently maps a single thread group and basic ramp-up/duration; multi-stage profiles and metric thresholds are surfaced as warnings.
- Generated scripts are untrusted assets and require human review before execution.
- Private and internal targets remain denied unless the Host explicitly authorizes them.
