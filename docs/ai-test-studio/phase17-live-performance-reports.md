# Phase 17: Live execution logs and unified reports

## Live performance output

The performance process runner now accepts an optional output callback. stdout/stderr chunks are sanitized before delivery; callback failures never interrupt the child process. The Desktop Host exposes a cursor-based polling endpoint:

- `GET /api/test-studio/performance/runs/logs?runId=<id>&after=<cursor>`

The endpoint returns bounded events, the next cursor, whether the process is still active, and whether older events have rolled out of the retained window. The Host retains at most 500 events per run and keeps logs only for the most recent 50 completed runs. The workbench polls while a run is active and renders the live stream. Existing cancellation remains available through the cancel endpoint.

## Unified report center

- `GET /api/test-studio/reports?projectId=<id>`

The endpoint normalizes saved UI automation runs and workspace-confined performance reports into a chronological project report feed. The UI report page displays report count, pass/fail counts, category, execution time, duration, performance metrics and quality-gate verdict.

API replay/workflow execution records are intentionally not included yet: the current durable execution record schema does not link those records to a project ID. Attributing them to a project would be unreliable. A later schema migration should add a project reference before API records are merged into this feed.

## Limits and safety

- Live output is cursor-polled, not a persistent WebSocket/SSE connection.
- Output is sanitized before storage and delivery; log retention is bounded.
- This phase does not change process exit or cancellation semantics.
- Unified report center currently covers UI automation and performance runs; API records are explicitly identified as omitted.
- Performance reports remain local to each authorized project workspace.
