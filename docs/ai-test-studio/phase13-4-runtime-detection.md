# Phase 13.4.1 — Performance runtime detection

The performance engine can detect local k6 and Apache JMeter installations from PATH.

- Detection is read-only: it does not install tools or contact a test target.
- Version checks execute only the discovered absolute executable with the fixed `--version` argument.
- Process execution uses `shell: false`, a bounded timeout, and bounded output.
- Windows JMeter `.bat` launchers are identified but not invoked; version verification is skipped to avoid shell execution.
- A detected runtime is not permission to start a load test. Execution remains a separate, explicit user action with target allowlisting and load caps.

This phase does not execute performance scenarios.
