# A2 — first real handoff

Status: **Claude path complete; Codex path in progress**, 2026-12-15. Milestone B
has not started. The Claude runtime has satisfied A2's real
Specifier → Builder → recorded-build acceptance path. The Codex runtime made its
first real calls (Specifier contract succeeded, Builder began generating then hit
an account usage limit); a clean retry runs after the reported usage reset. No
automatic retries or policy relaxations were introduced inside a run.

## Update log

- **~22:20** Claude account session limit reset reported by the first failed run.
- **22:00** First real Codex run under the accepted parity policy: Specifier
  returned a validated AC-01…AC-07 contract (real tokens, unknown dollar cost);
  Builder started editing the workspace and ran install, then Codex returned an
  account usage limit (reset reported ~Dec 16 12:31 AM). Run ended `error` /
  `not_reached`, shown honestly in the operator session.
- **23:35** Real Claude A2 run through `npm start` **succeeded end to end** after
  the Claude allowance reset — see "Completed Claude handoff" below.
- The integration now diagnoses the observed Codex usage-limit event shape with an
  actionable reason, mirroring the Claude session-limit handling. A sanitized
  fixture and focused check were added.

## Completed Claude handoff (2026-12-15, 23:35)

A real `npm start` → New app session with installed Claude 2.1.197 produced:
the Specifier contract, a Builder-generated Vite vanilla-JS habit tracker from a
completely empty workspace, and a factory-observed build. `npm ci
--ignore-scripts --no-audit --no-fund` and `npm run build` both exited 0 in a
separate snapshot/check directory, emitting a static `dist/`. The operator
session showed the recorded outcome and returned to the menu with the terminal
restored. Reported cost **$0.4406** (known), 2/2 agent calls, 105s. Status
`blocked` / `phase_outcome: handoff_recorded` — the intended A2 intermediate
result; agent review belongs to milestone B.

Evidence:
- Run report (local run artifact, not published)
- Handoff transcript (local run artifact, not published)
- Factory-observed check (local run artifact, not published)
- Builder self-report (local run artifact, not published)
- [Operator terminal capture](evidence/a2-claude-success-terminal.txt)

The generated app's functional/browser behavior is not independently verified;
the Builder's claims are self-reported and kept separate from the factory-observed
build result.

## First Claude attempt (session-limit, retained)

This earlier attempt is retained unchanged as the first real Claude submission.
The actual `npm start` session reached Ready with the installed Claude 2.1.197
account. New app submitted:

> Build a habit tracker: add habits, mark completion today, show streaks, persist
> across reloads, and visibly reject empty names.

The Specifier CLI exited 1 with `is_error: true` and the session-limit message.
The runtime reported reset at **10:20pm local time**. This is provider
output, not a guarantee of later availability. Runtime-reported cost was **0**;
no contract was returned, and there was no Builder invocation or generated-app
build. Machina recorded `status: error`, `phase_outcome: not_reached`, showed the
result in the same session and exited normally from the menu with the TTY
restored.

Evidence:
- Run report (local run artifact, not published)
- Exact handoffs/transcript (local run artifact, not published)
- Exact delivered request (local run artifact, not published),
  argv (local run artifact, not published),
  version/readiness (local run artifact, not published),
  recorded cost/result (local run artifact, not published)
- Raw CLI stream (local run artifact, not published)
- [Actual operator terminal](evidence/a2-claude-terminal.txt)
- [Sanitized replay fixture](../../python/tests/fixtures/claude-2.1.197-session-limit.jsonl)

The startup event advertised only StructuredOutput, no execution tools, no MCP
servers and no plugins, under `dontAsk`. It confirms that startup configuration
for this attempt, not a completed model response or exercised Builder profile.
Claude's installed help documents safe mode preserving authentication and
permissions; current upstream docs can describe newer versions, so the installed
CLI and observed event take precedence for this result.

The original failed run is retained as recorded. Its generic error message is
not retroactively rewritten. The integration now recognizes this observed
session-limit shape and displays an actionable reason on subsequent attempts.
A controlled actual-entry PTY check verifies that diagnosis and that no Builder
call follows the error.

## Codex findings

Codex 0.177.4 is installed and the normal ChatGPT login is present.
[Sanitized readiness](evidence/a2-readiness.txt) and
[inspection metadata](evidence/a2-codex-findings.json) are saved.

The exact-version success-event definition contains token usage, not a reported
dollar amount. The locally generated token-notification schema agrees with that
accounting shape. Under the **accepted resume-tool parity policy**, unknown
subscription dollar cost is preserved and the bounded handoff proceeds while call
and time limits stay enforced; no dollar ceiling is claimed.

### First real Codex run (22:00)

The parity policy let the first real Codex calls proceed through `npm start`:

- **Specifier succeeded.** Codex 0.177.4 returned a validated AC-01…AC-07 contract
  with explicit date/streak assumptions (7,915 input / 390 output tokens, reported
  dollar cost null). The Specifier ran with `-s read-only`, shell tool disabled,
  and only `reasoning`/`agent_message` items — no forbidden tool or delegation
  events.
- **Builder began generating, then hit an account usage limit.** With `-a never`
  and `-s workspace-write`, the Builder ran `ls`/`node -v`, wrote `package.json`
  and `build.js`, and ran `npm install --package-lock-only` (exit 0) before Codex
  emitted a usage-limit `error`/`turn.failed` (reset reported ~Dec 16 12:31 AM).
  The run ended `error` / `not_reached` and was shown honestly in the session.

So the capability and accounting concerns no longer block a real Codex handoff: a
real contract was produced and the Builder profile executed app edits and commands
without permission bypasses. The one remaining gap is finishing an **uninterrupted**
Builder submission + observed build; the usage limit cut the first attempt short.
A clean retry is scheduled after the reported reset.

Evidence (first run):
- Transcript (local run artifact, not published)
  (Specifier contract + Builder failure)
- Specifier result (local run artifact, not published)
- Builder raw stream + usage-limit event (local run artifact, not published)
- [Operator terminal capture](evidence/a2-codex-parity-terminal.txt)

The integration now diagnoses this observed Codex usage-limit event shape with an
actionable reason (mirroring the Claude session-limit handling); see the
[sanitized fixture](../../python/tests/fixtures/codex-0.177.4-usage-limit.jsonl) and
`test_observed_codex_usage_limit_is_actionable`.

Sources: [versioned event definitions](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/exec/src/exec_events.rs),
[versioned tool registration](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/tools/spec_plan.rs),
[versioned configuration schema](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/config.schema.json),
[official non-interactive guide](https://learn.chatgpt.com/docs/non-interactive-mode).

The accounting question is recorded in
[the blocker/decision document](a2-blockers.md). The operator **accepted** the
resume-tool parity policy: unknown subscription dollar cost is preserved, work is
bounded by call counts and time, role-appropriate runtime permissions are used,
and forbidden tool/delegation activity is rejected from returned events. This
superseded the earlier stop-on-unknown-cost rule and unblocked real Codex calls.

## Independent implementation and validation

- Each Claude call now receives `--max-budget-usd` for the controller's remaining
  allowance, without selecting another model. This flag is an additional bound,
  not a hard dollar-ceiling guarantee. The real failed call's argv includes it.
- Intermediate progress is represented by `phase_outcome: handoff_recorded`;
  run status remains blocked pending milestone B review. No unreviewed result
  can be presented as agent_reviewed.
- Builder parent IDs now reference the Specifier reply. Context manifests list
  only delivered inputs and selectors; protected transcript/settings artifacts
  are not falsely listed as delivered role context. Exact delivered prompts
  are checked against bridge captures.
- Snapshot/check destinations must be fresh. Linked source roots, linked entries
  and special entries are rejected. Dependencies, .git, prior dist/cache output
  and known credential files are excluded before copying.
- A controlled static-app fixture runs actual `npm ci --ignore-scripts
  --no-audit --no-fund` and `npm run build` in a separate check directory. Its
  dist/ artifact exists only in the check directory; the snapshot and live
  workspace remain separate. A postinstall marker does not execute.
- Checks cover app-caused missing contracts, credential-environment omission,
  bounded logs, timeouts, preserved raw partial output and honest unknown cost.

**46 checks pass:** 20 Python process/protocol checks, 9 actual-entry PTY checks
and 17 TypeScript bridge/UI/build checks. Type checking passes.
[Full check output](evidence/a2-checks.txt), [typecheck output](evidence/a2-typecheck.txt),
[build/snapshot checks](../../tests/factory.test.ts),
[PTY checks](../../python/tests/test_terminal.py).

The successful build fixture is controlled code. It is not a real Builder app,
real coordination evidence or independent functional verification.

## Remaining A2 acceptance

| Requirement | State |
| --- | --- |
| Real operator submission and honest failure/result handling | Observed (Claude session-limit, then a full success; Codex usage-limit) |
| Claude contract, fresh Builder implementation and recorded app build | **Observed** — run tSJIYg, build passed, dist/ produced |
| Claude Builder editing/command permissions | **Exercised** with a real Builder generating a Vite app |
| Codex no-tools/customization profile | **Exercised** — Specifier ran read-only with shell tool disabled, no forbidden events |
| Codex accounting under agreed policy | **Resolved** — parity policy accepted; unknown cost permitted, call/time limits enforced |
| Real Codex contract, Builder and app build | Contract + Builder edits observed; uninterrupted Builder submission + build pending usage reset |
| Snapshot/install/build mechanics and context/artifact fidelity | Passing controlled integration checks + real Claude build |
| Intermediate/final status distinction | Implemented and checked |

The Claude acceptance path is complete. The only outstanding A2 item is an
uninterrupted Codex Builder submission plus its observed build; the first real
Codex attempt was cut short by an account usage limit after a successful
Specifier contract and real Builder edits. A clean retry runs after the reported
reset (~Dec 16 12:31 AM). Do not begin milestone B until that Codex run is
recorded.
