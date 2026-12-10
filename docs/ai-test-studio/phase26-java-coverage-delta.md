# Phase 26: Java JaCoCo snapshot delta comparison

## Goal

Compare two saved Java white-box snapshots for the same project so a tester can inspect runtime coverage movement between imported reports.

## Behavior

- The Java white-box workspace offers a before/after comparison using snapshots already saved for the selected project.
- Matching JaCoCo counters show covered-item delta, total-item delta, and percentage-point delta.
- Missing counters and null percentages remain unavailable; the UI never substitutes source/class static-analysis counts for runtime coverage.
- The comparison is computed from the two imported snapshots and is not persisted as a new measurement.
- The UI explicitly warns that temporal association is not proof that a particular API run caused the change. A run's Phase 25 baseline reference remains metadata only.

## Boundaries

- This phase compares only the aggregate counters already stored in snapshots.
- It does not claim method-level delta: persisted snapshots retain only a bounded sample of uncovered method identities.
- Both snapshots must belong to the currently selected project because the workspace loads snapshots through the project-scoped Host route.
- No source, class bytes, archives, API payloads, credentials, or raw JaCoCo XML are uploaded or newly persisted.

## Validation

Unit tests cover positive counter changes, null percentage handling, and counters missing from one side. CI remains the authoritative integration/typecheck/build validation.
