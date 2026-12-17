# A2 blockers and proposed accounting decision

Observed 2026-12-15. These blockers leave A2 incomplete; they are not successful
runtime acceptance evidence.

## Claude account usage limit

The real `npm start` → New app habit-tracker attempt reached the installed
Claude 2.1.197 Specifier call. It returned exit 1, `is_error: true`, the session
limit message and runtime-reported cost 0. Its startup event exposed only the
StructuredOutput response mechanism, with no MCP servers or plugins, under
`dontAsk` permission mode. There was no contract, Builder call or build check.
The runtime reported reset at 10:20pm local time; that is provider output,
not a guarantee that a later attempt will succeed. No automatic retry or account/
model switch was performed.

Saved run: report (local run artifact, not published),
raw events (local run artifact, not published),
[terminal](evidence/a2-claude-terminal.txt).

## Codex 0.177.4

The exact installed-version source defines `TurnCompletedEvent` with token
usage; its usage fields contain no dollar amount. The token event schema generated
by the installed binary likewise has no reported dollar cost. This does not
establish that account billing can never be inspected elsewhere; it establishes
that the integration's verified success/accounting channel cannot satisfy the
current dollar-accounting contract.

Disabling `features.shell_tool` removes shell tools, but the same version adds
other utility tools independently; apply_patch is registered from model
capabilities. A read-only sandbox therefore does not establish a no-tools
Specifier. A supported CLI-wide no-tools profile has not been verified. The
current capability blocker remains; no real Codex model request was made.

Sources:
- [Installed-version event definitions](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/exec/src/exec_events.rs)
- [Installed-version tool registration](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/tools/spec_plan.rs)
- [Installed-version configuration schema](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/config.schema.json)
- [Official non-interactive guide](https://learn.chatgpt.com/docs/non-interactive-mode)

## Proposed accounting exception — not approved or implemented

The existing policy is unchanged: stop when reported dollar cost is missing.
A possible A2-only exception, requiring explicit approval, would permit one
subscription-authenticated Codex handoff run with:

- At most two model calls: one Specifier and one Builder; no retries.
- At most 10 minutes per call and 45 minutes overall, with tracked-group cleanup.
- Runtime-reported token usage retained. Dollar cost explicitly unknown, with
  no fabricated estimate and no claim of a $5 spending ceiling.
- No extension to milestone B or changes to Claude's dollar-accounting policy.
- All role-permission/customization requirements still mandatory. This exception
  alone cannot clear the separate no-tools Specifier blocker.

Alternative: retain strict dollar accounting and leave Codex acceptance blocked.
