# Phase 15: Performance reports and run history

## Scope

Phase 15 adds a shared result model for k6 and Apache JMeter, persists a report beside each local run, and exposes project-scoped report history for the Performance workbench.

## Result normalization

The performance engine exports:

- `parseK6Summary`: reads the JSON emitted by k6 `--summary-export`.
- `parseJMeterJtl`: reads the default CSV JTL format (XML JTL is deliberately rejected with a clear message).
- `analyzePerformanceOutput`: dispatches by engine.
- `comparePerformanceMetrics`: calculates absolute/percentage deltas and direction-aware latency/error/throughput labels.

Normalized metrics include sample count, successful/failed requests, error rate, average/min/max latency, p50/p90/p95/p99 latency, throughput, received bytes and sent bytes.

k6 metrics are taken from the engine summary. JMeter percentiles are calculated from the sample-level `elapsed` column using linear interpolation. JMeter throughput is sample count divided by the observed timestamp span (including the final sample's elapsed time).

## Local persistence and API

Each run writes `.ai-test-studio/artifacts/performance/<run-id>/report.json` inside the authorized project workspace. The report includes the project/scenario identifiers, engine, redacted process summary, normalized metrics, warnings and save timestamp. It does not persist generated script source or credentials.

- `GET /api/test-studio/performance/runs/history?projectId=<id>` returns at most 50 reports for the selected authorized project.
- The Host resolves and checks the report directory and each report file before reading it; report writes use exclusive creation.
- Incomplete, malformed or unreadable report folders are skipped instead of failing the whole history request.

## Workbench

The Performance workbench displays the latest normalized metrics, persisted history, and comparison between two selected reports. The comparison highlights changes in average/P95/P99 latency, throughput and error rate.

## Current limitations

- JMeter XML JTL is not supported; use CSV output.
- Live stdout/stderr streaming is not included; process output appears after the run finishes.
- The report is local to the selected project workspace and is not synchronized to a server.
- Historical comparison is descriptive; no automatic pass/fail regression threshold is enforced yet.
- A run without a valid engine summary still persists its process status and warnings, but does not fabricate metrics.
