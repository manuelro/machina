# B1 — bounded agent conversation

Status: **implemented and checked with controlled replies**, 2026-12-16. Real
dual-runtime observation of the full conversation belongs to B2. B1's defined
evidence is focused controller checks with injected replies at the CLI boundary —
not real agent calls — so it is complete without consuming runtime allowance.

## What B1 adds over A2

A2 stopped after one Builder submission and one build (`handoff_recorded`). B1
makes the controller run the full bounded conversation and reach the planned
final-status vocabulary:

- **Clarification routing.** A Builder `question` is routed to the Specifier,
  whose answer is appended to an append-only `addendum.md` and delivered to a
  fresh Builder call that retains the workspace. A scope-changing answer returns
  `blocked` (status "blocked") without any in-run operator prompt. Clarifications
  are bounded by `questions`; a further question ends at `limit_reached` without
  an invented answer.
- **Specifier review.** After `ready_for_review`, the controller snapshots the
  source, runs the factory install/build, assembles a bounded source bundle
  (`src/factory/bundle.ts`, 100k-char budget, inventory + inclusion/omission
  record, lockfiles referenced not inlined), and asks the Specifier to mark every
  criterion `met`/`unmet`/`uncertain` with evidence and return `accepted`/`revise`.
  The factory-observed build is labeled authoritative over the self-report.
- **Revision cycles.** A `revise` (or any criterion not met / failing build)
  sends the review issues, criterion verdicts and build diagnostics to a fresh
  Builder, up to `cycles`. A completed review consumes one cycle.
- **Acceptance.** `agent_reviewed` is produced only when the review is `accepted`,
  every contract criterion is marked `met`, and the factory build passed. Source
  review is explicitly stated not to verify browser behavior.
- **Final statuses** are exactly `agent_reviewed`, `limit_reached`, `blocked`,
  `error`, `interrupted`. Cycle, clarification, per-call, overall-time and
  accounting limits are checked before every agent call and build; unknown
  subscription cost is recorded without blocking the bounded run.
- **Honest reporting.** The report distinguishes the reviewed source snapshot,
  the latest workspace, the factory-observed build result and the Builder's
  self-reported claims. Protected contract/prompt/transcript artifacts are
  fingerprinted around every call and a change aborts the run as `error`.

The controller takes injected `agent`/`check` dependencies so these paths are
checked deterministically without the bridge or real runtimes.

## Evidence

**70 automated checks pass; type checking passes.** 34 Python
process/protocol/PTY checks and 36 TypeScript bridge/UI/build/controller checks.
[Full output](evidence/b1-checks.txt).

Focused controller checks ([tests/controller.test.ts](../../tests/controller.test.ts),
injected replies, both `claude` and `codex` reply formats):

| Path | Check |
| --- | --- |
| Acceptance | accepted review + all criteria met + passing build → `agent_reviewed` (both formats) |
| Question / answer / continuation | question → Specifier answer → `addendum.md` → fresh Builder carries the addendum |
| Scope change | scope-changing clarification → `blocked`, no operator mediation |
| Revise / fix / review | `revise` → fresh Builder with issues+verdicts+build diagnostics → `accepted`, 2 cycles |
| Builder blocked | `blocked` submission → `blocked` |
| Cycle limit | persistent `revise` → `limit_reached` at the cycle bound |
| Clarification limit | second question past the bound → `limit_reached`, no invented answer |
| Accounting limit | known cost leaving < minimum → `limit_reached` before the next call |
| Unknown cost | null costs → run completes, aggregate stays unknown |
| Per-call timeout | `timeout` reply → `limit_reached` |
| Overall time | run-time exhausted → `limit_reached` before the next call |
| Malformed output | invalid Builder or Review reply → `error`, never `agent_reviewed` |
| Interruption | runtime-reported `interrupted`, and operator cancellation mid-call → `interrupted` |
| Failing build | accepted review but failing build → not `agent_reviewed` |
| Protected artifacts | a mutation during a call → `error` |
| Context fidelity | saved `message-N-prompt.txt` equals delivered prompt; context lists only delivered inputs; purposes `contract`/`implementation`/`review` |

CLI-boundary coverage ([python/tests/test_terminal.py](../../python/tests/test_terminal.py),
real TypeScript↔Python bridge driving a fixture CLI through a PTY): the full
`contract → builder → review` conversation reaches `agent_reviewed`; unknown and
partial reported cost keep the dollar aggregate unknown; the known-cost threshold,
observed account-usage failure, invalid output, nonzero exit, missing terminator,
and raw-mode/OS-signal cancellation with tracked-group cleanup all stop honestly.

## Not yet done (B2)

Real habit-tracker experiments per runtime through `npm start`, manual app
observation via the loopback preview helper, and `docs/slice-results.md`
answering the five learning questions. The Codex real-handoff retry (blocked by
an account usage limit in A2) also remains outstanding.
