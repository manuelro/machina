# A1 — operator session and transport foundation

Status: **complete**, 2026-12-15. Milestone A is still incomplete: A2's real
agent handoffs and generated-build evidence remain pending.

The copied thesis-cli UI and resume-tool Python transport are integrated into
Machina's actual operator entry. A1 verification used the installed account only
for local readiness queries. All generation responses used controlled local CLI
processes; no real model calls were made.

## Acceptance evidence

| A1 requirement | Observation and evidence |
| --- | --- |
| Primary operator entry | Actual `npm start` launched in a PTY and reached Ready with the installed Claude account. [Saved terminal output](evidence/a1-live-terminal.txt). |
| Blocked readiness and Recheck | Actual-entry PTY check changes the controlled CLI login state and enables New app without relaunching. [PTY checks](../../python/tests/test_terminal.py), [passing run](evidence/a1-checks.txt). |
| Navigation, input, Escape | Empty submission shows an inline error, Escape returns to the menu, and rapid arrow/Enter input selects the intended item. No model invocation or run directory is created. Observed with installed local readiness and controlled CLI checks. |
| Changed prerequisite | Removing controlled login between request entry and submission prevents generation and preserves the draft in the actual terminal input field. |
| Progress, busy state, result and second app | UI checks suppress input while busy. Actual-entry PTY checks reach the result through TypeScript → Python → controlled CLI, show artifact paths, and start a second app with a separate run directory. The fixture intentionally supplies no build manifest; its recorded build-contract failure is expected. This is not generated-app validation. |
| Protocol and process failures | Invalid JSON, nonzero runtime exit and a missing success terminator reach an error result in the same terminal session. Bridge checks additionally reject malformed, duplicate, missing and false-success envelopes and reclaim descendants after bridge failure. |
| Unknown accounting | A controlled successful runtime answer without dollar cost stops before Builder invocation; UI/report identify cost as unknown. Interrupted calls also retain unknown cost rather than reporting zero. |
| Raw Ctrl-C and OS signals | PTY checks send raw Ctrl-C, OS SIGINT and OS SIGTERM while controlled runtime work has a live descendant. Exits are 130/130/143. Runtime, descendant and bridge PIDs no longer exist; partial raw logs and interrupted reports remain on disk. Original TTY attributes and visible cursor are restored. |
| Normal Exit and non-TTY behavior | Menu Exit is 0. Help is 0 without auth queries; non-TTY startup is 2 without auth queries or run creation. |
| NO_COLOR | PTY checks set NO_COLOR and FORCE_COLOR together and assert no SGR styling in application output. Node may print its own environment warning before startup. |
| Cleanup failure honesty | Session checks retain cleanup failures after a handled operation error, reject subsequent work and fail shutdown rather than claiming success. Cleanup precedes terminal teardown. |
| Setup and provenance | [README](../../README.md), [.nvmrc](../../.nvmrc), [CLI source hashes](../cli-reuse-provenance.json), [runtime source hashes](../runtime-reuse-provenance.json). |

## Checks run

```sh
nvm use
npm run typecheck
npm test
npm run runtime:probe
```

- TypeScript type checking passed: [output](evidence/a1-typecheck.txt).
- **39 checks passed**, with no skips: 18 Python process/protocol checks, 8 PTY
  checks and 13 TypeScript bridge/UI checks. [Full output](evidence/a1-checks.txt).
- The signal PTY check contains three active-work cases, and the runtime-error
  PTY check contains three failure cases; these are grouped under two of the
  eight PTY test methods.
- The PTY suite launches the actual Machina entry with tsx and the repository's
  tsconfig in temporary settings/runs directories. Only a small controlled CLI
  executable is substituted on PATH. It is not a replacement production runtime
  or an alternate UI. Temporary test runs are inspected before test cleanup.
- Separately, a real `npm start` session used the installed Claude executable and
  account to demonstrate readiness/menu behavior; no nonempty request was
  submitted. [Terminal evidence](evidence/a1-live-terminal.txt).
- [Sanitized installed-runtime readiness](evidence/a1-readiness.txt) records local
  executable/version/login checks and Codex's capability blocker. No credential
  contents or account identifiers are included.

Verification used Node 24.24.0, npm 11.21.3 and Python 3.13.4 on macOS. The local
runtime versions are recorded in the readiness evidence. Source code, assertions
and command output are linked so the checks can be repeated without provider
access.

## Integration fixes closed

- Menu selection now updates synchronously for multiple keys delivered before a
  React render; rapid Down/Down/Enter no longer accidentally opens New app.
- Shutdown always attempts process cleanup before unmounting Ink and restoring
  terminal mode. Cleanup failures remain visible even after the UI handles an
  operation error; later work cannot hide the failure.
- Interrupted attempted calls report unknown accounting instead of preserving a
  misleading zero amount.
- Readiness requires the existing account-login mode. An API-key login does not
  silently satisfy the account prerequisite.

## Boundaries and next phase

A1 establishes a usable operator session and tested local transport boundaries.
It does not establish real Claude/Codex generation, Specifier tool restrictions,
Builder capability, model-output quality or app correctness. Claude/Codex event
fixtures are not observations of current provider behavior.

Codex still has explicit role/customization permission and reported-cost gaps.
These block A2 acceptance for that runtime. The intermediate `handoff_recorded`
marker also needs reconciliation with final run statuses during A2.

A2 is next: verify the real runtime profiles/accounting policy and obtain one
real Specifier → Builder → recorded build outcome per runtime from the operator
CLI. Clarification, review, revision cycles, preview and the habit-tracker
experiments remain milestone B. Local execution is not isolated from host files,
credentials or network; detached processes outside tracked groups remain a known
limitation, as documented in the README and plan.
