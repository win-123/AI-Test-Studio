# Phase 16: Performance quality gates

## Scope

Phase 16 adds deterministic pass/fail evaluation for normalized k6 and JMeter metrics. A quality gate is configured separately from engine-native k6 threshold expressions so the same limits work with both engines.

## Scenario configuration

Add an optional `qualityGate` object to a performance scenario:

```json
{
  "qualityGate": {
    "maxP95ResponseTimeMs": 500,
    "maxErrorRate": 0.01,
    "minThroughputPerSecond": 10,
    "minSuccessfulRequests": 100
  }
}
```

All fields are optional. Limits must be finite non-negative numbers; `maxErrorRate` must be between 0 and 1. The Host validates configuration before launching the local load generator.

## Evaluation semantics

- `maxP95ResponseTimeMs`: P95 must be less than or equal to the configured milliseconds.
- `maxErrorRate`: error rate must be less than or equal to the configured fraction (0.01 = 1%).
- `minThroughputPerSecond`: throughput must be greater than or equal to the configured requests per second.
- `minSuccessfulRequests`: successful sample count must be greater than or equal to the configured count.

The report stores `qualityGate.status` (`passed`, `failed`, or `not_evaluated`), individual checks, actual/expected values and failure explanations. The top-level `outcome` becomes `failed` when a configured gate fails, even if the underlying process exited successfully. Missing metrics never count as a pass; the gate is `not_evaluated`.

## Safety and compatibility

- Quality gate validation happens before process launch.
- Gate evaluation uses normalized engine metrics, not stdout text.
- Existing reports remain readable; quality gate fields are optional for older Phase 15 reports.
- This phase does not change k6's own native threshold expressions or terminate a load test early when a threshold is crossed. It evaluates the final result after execution.
