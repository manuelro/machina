# Project history

How Machina was designed and tested, kept for context. These files describe the
project at the time they were written, not its current behavior.

- [plan.md](plan.md): the original full design, only partly implemented. Docker
  isolation, generated acceptance tests and hidden tests were never built.
- [vertical-slice-plan.md](vertical-slice-plan.md): the smaller experiment that
  was built first. Its checkpoints stop before the latest changes.
- Results: [A1](a1-results.md), [A2](a2-results.md), [A2 blockers](a2-blockers.md),
  [B1](b1-results.md), [runtime failures](runtime-failure-findings.md),
  [scoped verification](lean-verification-results.md).
- `evidence/`: check output and terminal captures from those milestones.

Local paths and time zones were replaced before publishing. Run folders named in
these files (`runs/...`) were never published.
