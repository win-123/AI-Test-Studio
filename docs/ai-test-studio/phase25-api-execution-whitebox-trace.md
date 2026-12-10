# Phase 25: API execution to Java white-box evidence trace

## Goal

Make API workflow execution history explicitly reference a saved Java white-box snapshot from the same project. This creates an auditable relationship between a test run and the code-analysis baseline used during test planning.

## User workflow

1. Import Java source/class/JAR/WAR inventory and JaCoCo XML in the Java white-box workspace.
2. Save a bounded snapshot to a project (Phase 24).
3. Open API workspace and select the same project.
4. Optionally select one of that project's saved Java coverage snapshots as the workflow baseline.
5. Execute the API workflow. The durable execution record stores the snapshot ID.
6. Review the run history to see which white-box baseline was associated with that run.

## Data and validation

- Domain advances from version 7 to 8 and remains compatible with versions 1–7.
- Execution records gain an optional `coverageSnapshotId` reference.
- Host validates the reference format, existence, and same-project ownership before executing the workflow.
- Existing records and workflows without a baseline remain valid.
- The reference is metadata only; no source, class bytes, credentials, or API request data is copied into the snapshot.

## Important measurement boundary

Selecting a snapshot does **not** mean the API run generated new JaCoCo coverage. This phase provides traceability between an execution and a previously imported analysis baseline. A true before/after coverage delta requires a new runtime JaCoCo report collected from the application under test and imported as a separate snapshot. The UI must not claim otherwise.

## Validation

Schema tests cover valid snapshot references, invalid path-like references, and backward-compatible execution records. Host route validation enforces project ownership. CI must verify typecheck, build, and Host integration before this phase is considered accepted.
