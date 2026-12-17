> **Historical document.** It records earlier planning and does not describe current behavior.
> See the [README](../../README.md) for what Machina does today.

# Software Factory PoC: implementation plan

## Goal
Build an interactive terminal application launched with `npm start`. It checks
readiness, lets the operator choose New app and enter a natural-language request,
then produces an app with no human input during the generation run. Persist the
request as YAML; a request file is not required of the operator. Two agents do the
work: a Specifier defines "correct", and a Builder writes the code. Plain code,
not an agent, controls the loop.

This is a learning project. Generated apps may have bugs, but the factory must
report them honestly.

The Builder starts with an empty application workspace. It generates the app's
structure, framework/toolchain configuration, manifests, dependencies and code.
The factory supplies an execution/evaluation environment, not an app template.
Later, target rules may require a default component set or other reusable
building blocks; a component catalog and reuse system are not part of this PoC.

Planning estimate: 8–14 focused working days for this full plan, with one
developer using an AI coding agent, excluding approval waits. Runtime/auth and
generated dependency/toolchain issues are the main uncertainty. Re-estimate
after Phase 0 and the vertical slice; this is not a delivery guarantee.

## How to use this plan
This is the full reference plan, not the minimum required for a first experiment.
A vertical slice may implement a smaller subset while preserving the boundaries
needed to trust its results. Implementing the full plan is not a prerequisite
for running that experiment.

Before implementing the slice, record its scope and deferred items against this
plan. After running it, compare observed behavior, cost, failure modes and missing
capabilities against the full plan. Keep experimental findings separate from
claims that a full phase is complete.

Use the following comparison record after the slice. For each area, record
`implemented`, `deferred`, or `blocked`, link the run/check evidence, and state
what was learned. An untested property remains unverified.

| Area | Evidence to compare with the full plan |
| --- | --- |
| Specification | Criteria, assumptions, valid baseline failures, repair outcome |
| Implementation | App build, visible/hidden scores, known functional failures |
| Correction loop | Attempt history, feedback sent, improvement and final status |
| Isolation | Mounts, credentials, protected inputs, dependency preparation, offline evaluation |
| Limits and cost | Deadlines, cleanup, reported/estimated cost and unknown amounts |
| Inspectability | Saved source, selected output, test artifacts and honest report |
| Portability and CLI | Runtime(s) verified, supported commands and deferred settings |

## Working rules
- Implement one phase at a time. At the end, run its checks, show the results,
  and stop until I approve the next phase.
- Use YAML for all factory settings and config. JSON is allowed only where a
  tool requires it (package.json, tsconfig.json, CLI schemas) and for JSONL logs.
- Keep it small: no database, web UI, queue or parallel agents.
- If a CLI flag doesn't behave as described, record it and tell me. Never work
  around it by loosening permissions.

## Stack
- Factory: TypeScript on Node, with schema validation for YAML files
- Terminal UI: the same stack as `thesis-cli`:
  React, Ink and ink-text-input, with tsx for development/startup and TypeScript
  NodeNext modules/`react-jsx`. Reuse its menu, input, theme, TTY and cleanup
  patterns; do not copy its document/RAG, database or Ollama features.
- Agents: a pluggable agent runtime in non-interactive mode. Two runtimes are
  supported — Claude Code (`claude -p`) and Codex (`codex exec`) — behind one
  interface (see "Agent runtime"). Each agent picks its runtime in settings.
- Isolation: Docker
- First target: a static browser app tested with Playwright. The Builder chooses
  its framework, libraries and internal structure. For this PoC, integration
  requires Node/npm, a committed `package-lock.json`, `npm run build`, and static
  output in `dist/`. These are execution contracts, not starter code. Backends
  and arbitrary system-package installation are outside the first target.

## Structure
```
factory/
├── settings.yml
├── requests/habit-tracker.yml
├── targets/browser-app/
│   ├── target.yml          # build/output contract, evaluator and spec rules
│   └── playwright.config.ts
├── prompts/
│   ├── specifier.md
│   └── builder.md
├── sandbox/Dockerfile
├── src/
│   ├── cli/
│   │   ├── index.ts        # npm start entry and optional automation dispatch
│   │   ├── interactive.ts  # TTY detection and session lifecycle
│   │   └── ui/             # Ink app, readiness/menu/input/progress/result views
│   ├── config.ts
│   ├── controller.ts       # loop and stop rules
│   ├── agents.ts           # Specifier/Builder orchestration (runtime-agnostic)
│   ├── runtimes/
│   │   ├── index.ts        # Runtime interface + factory by name
│   │   ├── claude.ts       # claude -p command + event parsing
│   │   └── codex.ts        # codex exec command + event parsing
│   ├── sandbox.ts          # the only code that calls docker
│   ├── runner.ts           # build, tests, failure formatting
│   ├── ids.ts              # short id + human-friendly slug
│   └── report.ts
├── tests/
├── runs/active.yml         # pointer to the most recent run
└── runs/<id>-<slug>/       # gitignored, e.g. runs/k3f9za-habit-tracker/
    ├── request.yml
    ├── settings.yml        # copy used for this run
    ├── state.yml           # status, scores, hashes and artifact availability
    ├── spec.md             # locked
    ├── tests/visible/      # locked
    ├── tests/hidden/       # locked, never mounted for the Builder
    ├── workspace/          # only place the Builder writes
    ├── attempts/<n>/       # snapshot and results
    ├── output/             # best attempt
    ├── log.jsonl
    └── report.md
```

Run artifacts may include tool-required JSON output such as Playwright results
and raw runtime answers. Factory-owned settings, pointers and state use YAML;
event logs use JSONL. Credentials never belong in copied settings or logs.

## settings.yml
```yaml
agents:
  specifier:
    runtime: claude          # claude | codex
    model: sonnet            # runtime-specific id; "default" uses the runtime default
    effort: high             # none|minimal|low|medium|high|xhigh|max
    max_turns: 10
    timeout_minutes: 10
  builder:
    runtime: claude
    model: haiku
    effort: medium
    max_turns: 40
    timeout_minutes: 20

limits:
  max_attempts: 5
  max_usd_per_run: 5.00
  min_usd_to_start_call: 0.25
  stuck_after_attempts: 2     # attempts in a row with no improvement
  max_run_minutes: 90

execution:
  install_timeout_minutes: 5
  build_timeout_minutes: 5
  test_timeout_minutes: 10
  cleanup_grace_seconds: 30

sandbox:
  memory_mb: 4096
  cpus: 2
  pids_limit: 256

# Required for each Codex model used; replace placeholders with verified rates.
# Store a concrete model id, a source URL and a verification date with each rate.
pricing:
  codex: {}
# Example entry shape under pricing.codex.<model-id>:
#   input_usd_per_million: <nonnegative number>
#   cached_input_usd_per_million: <nonnegative number>
#   output_usd_per_million: <nonnegative number>
#   source: <pricing URL>
#   verified_on: <YYYY-MM-DD>

acceptance:
  build_must_pass: true
  visible_pass_rate: 1.0
  hidden_pass_rate: 0.8       # tolerated imperfection

feedback:
  hidden_failures: criterion_id   # criterion_id | count | none

auth:
  claude:
    mode: oauth_token         # oauth_token | api_key
  codex:
    mode: chatgpt             # chatgpt (codex login) | api_key
```

Configuration validation rejects unknown fields and invalid combinations.
Counts must be positive integers; CPU limits and timeouts must be positive;
acceptance rates must be in [0, 1]; pricing rates must be nonnegative;
money limits must be positive, and `min_usd_to_start_call` cannot exceed the run
cap. Reject unsupported runtime/model effort or turn settings rather than
silently ignoring or translating them. Phase 0 establishes supported values.
The illustrative settings above are subject to that verification.

Codex requires an explicit priced model, not `default` or an unresolved alias.
Claude may use `default` because its cost comes from the runtime. Pricing is a
reporting estimate, including when authentication uses a subscription; it is not
a statement of the subscription's marginal charge.

## Request file
```yaml
name: habit-tracker
target: browser-app
request: |
  A habit tracker where I can add habits, mark them done for today,
  and see my current streak for each one.
expectations:
  - Data survives a page reload
  - Empty habit names are rejected with a visible message
out_of_scope:
  - User accounts
  - Any backend
```

## Agents

### Specifier
- Has no tools. Receives the request and the target's rules.
- Returns structured output containing the spec, visible tests and hidden
  tests. The controller writes the files.
- The spec has numbered criteria (AC-01, AC-02...) and an exact interface:
  routes, labels, roles, test IDs, messages and storage behavior.
- Every test title starts with its criterion ID. Every criterion has at least
  one visible test.
- Hidden tests use different data and edge cases, but only check behavior
  stated in the spec.
- It lists any assumptions it made about ambiguous requests.
- Its structured schema has explicit criteria, assumptions and test file
  records, each with a relative path and source text. Criterion IDs are unique.
  Require at least one criterion and one visible and one hidden test. Hidden
  tests may reference only declared criteria.
- Tests address browser-observable behavior, not a particular framework or app
  module import. Fixed harness smoke tests verify the evaluator separately and
  are outside generated acceptance scores.

### Builder
- Can read and edit files and run commands, only inside its container.
- Sees the spec, visible tests, workspace and last failure summary.
- Starts with a fresh session on each attempt.
- Chooses and may revise application dependencies, manifests, lockfile, build
  scripts and configuration. It cannot change the spec, tests, factory harness
  or execution contract. Use npm registry dependencies supported by the supplied
  Node/Linux environment; do not require system packages or dependency lifecycle
  scripts in this PoC.

## Agent runtime
One interface, two implementations, modeled on `resume-tool`
(`ui/authoring_execution.py`): a single `build_command` + `run` per runtime, and
one normalizer that hides the differences. `agents.ts` never names a runtime; it
asks the factory in `runtimes/index.ts` for the one the agent's settings select.

### Runtime interface
```ts
interface Runtime {
  // argv + how the prompt is delivered (arg vs stdin)
  buildCommand(call: AgentCall): {
    argv: string[];
    stdin?: string;
    answerPath?: string;      // controller-provisioned path inside the container
  };
  // normalize process outcome, events and any controller-read answer file
  parse(execution: {
    exitCode: number | null;
    timedOut: boolean;
    events: unknown[];
    answerText?: string;
  }): {
    structured?: unknown;     // Specifier's schema output
    finalOk: boolean;         // saw the runtime's success terminator
    costUsd: number | null;   // null when the runtime doesn't report it
    usage: TokenUsage;        // normalized token counts
  };
}
```
Both runtimes: non-interactive, single turn, JSONL event stream captured to the
attempt folder, fresh session, no MCP, resource/budget caps applied before the
call.

Here, single turn means one submitted user request per fresh session; internal
model/tool steps are allowed for the Builder. Specifier calls and repairs have
their own artifact folders, since they precede Builder attempts.

The execution wrapper owns container lifecycle, stdin/stdout/stderr capture,
streaming progress, answer-file collection and deadlines. Runtime adapters own
argv construction, event interpretation and capability checks; `agents.ts`
never branches on runtime name. Success requires a zero process exit code, a
valid terminal event, no runtime failure, and valid schema output when required.
Missing answers, malformed JSONL, truncated streams and tool-policy violations
are failed calls even if a success event appears. Retain raw artifacts for
diagnosis without including credentials in commands or logs.

Phase 0 must establish how each runtime enforces supported effort/turn settings,
fresh sessions, no MCP and Specifier tool restrictions. A read-only sandbox does
not mean no tools. Rejecting a forbidden tool event after execution detects a
violation but does not prevent it; if prevention is unavailable, record the gap
and resolve it before claiming the no-tools requirement is met. Do not silently
weaken it.

The command/flag examples below are hypotheses to verify in Phase 0, not a
substitute for testing the pinned installed versions.

### Claude Code (`runtimes/claude.ts`)
- `claude -p --output-format stream-json --verbose`, with `--model`,
  `--max-turns`, `--max-budget-usd`, `--no-session-persistence`,
  `--append-system-prompt-file`.
- Specifier: `--json-schema <schema>` and `--tools ""`. Read `structured_output`
  from the `result` event; treat a missing field as a failed call. Allowed tool
  identity is exactly `StructuredOutput`.
- Builder: `--permission-mode dontAsk` and `--allowedTools "Read,Edit,Write,Bash"`.
  Do not use `--dangerously-skip-permissions`.
- Success terminator: the final event is `type: "result"` with `is_error: false`.
  Cost: read `total_cost_usd` from that event.
- Auth: `api_key` → pass `ANTHROPIC_API_KEY` and add `--bare`; `oauth_token` →
  pass `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) and omit `--bare`
  (it ignores that token).

### Codex (`runtimes/codex.ts`)
- `codex exec --json --skip-git-repo-check -C <workdir>`, with `-m <model>` and
  `-c model_reasoning_effort=<effort>`. The prompt goes on **stdin** (`-`), not as
  an argument.
- Sandbox is Codex's own flag, not a permission mode: Specifier runs
  `-s read-only` (and `--ephemeral`), Builder runs `-s workspace-write` scoped to
  `-C <workspace>`. We still run inside Docker regardless.
- Builder sessions must also be fresh and nonpersistent, using the mechanism
  confirmed in Phase 0. Codex's `max_turns` mapping must be verified; if unsupported,
  revise the runtime-specific settings contract before enabling this runtime.
- Structured output: pass `--output-schema <schemaPath> -o <answerPath>`; read the
  spec/tests from `<answerPath>` after the run rather than from an event field.
- Success terminator: the final event is `type: "turn.completed"`; reject if any
  `turn.failed`/`error` event appears or if more than one turn starts. Guard tool
  activity to `reasoning`/`agent_message` for the Specifier.
- Auth: `chatgpt` → rely on `codex login`; `api_key` → pass `OPENAI_API_KEY`.
  Provision only the login credential material required by the CLI into an
  isolated container home; never mount the host home or its whole config tree.
  Verify refresh/write requirements and cleanup in Phase 0. If this cannot work
  within the stated boundaries, report it as a blocker rather than switching
  authentication modes without an explicit settings change.

### Budget and cost (runtime-aware)
- Before each call, allocate what remains of the run's accounting cap and pass
  it to the runtime when a supported budget parameter exists.
- Claude reports `total_cost_usd`; add it up afterward. This is an estimate and
  can overshoot.
- Codex does not report a dollar cost — only token usage. Estimate its cost from
  normalized tokens times a per-model price in settings, and mark it as an
  estimate in the report. Claude receives a runtime budget parameter; this is
  not a guarantee against overshoot. Codex's cap is advisory and checked between
  calls. Neither is presented as a hard dollar ceiling.
- Normalize input, cached-input and output tokens. For Codex, cached input is a
  subset of total input: estimate uncached input at the input rate, cached input
  at the cached rate, and output at the output rate. Phase 0 verifies the source
  fields and avoids double-counting reasoning/output tokens. Unknown models or
  incomplete pricing fail validation before a paid call.
- If a call has neither a reported cost nor sufficient usage for an estimate,
  charge its full allocated budget for stop decisions. Report this separately
  as an unknown-cost reserve, not as measured spend. Specifier calls and repair
  calls count toward the same run cap.
- Start no call when the remaining accounting budget is below
  `min_usd_to_start_call`. Cost summaries distinguish runtime-reported amounts,
  token estimates and unknown-cost reserves.
- The overall deadline starts when the run folder is created. Every container
  operation uses the smaller of its own timeout and the remaining run time.
  On timeout or interruption, stop and remove the container, including child
  processes, before inspecting or copying its workspace. Cleanup and report
  writing may use `execution.cleanup_grace_seconds` beyond the deadline. Image
  construction is an explicit setup task, not an unbounded part of a run.

## Sandbox
- One image: Playwright's official image, both agent CLIs (Claude Code and
  Codex), Node/npm, the fixed evaluator and a static preview server. It contains
  no application scaffold or preset app dependencies. Pin the factory tools;
  the Playwright package and image versions must match.
- Container layout: `/runner` (fixed harness and its own dependencies), `/work/app`,
  `/work/tests`, `/work/spec.md`.
- Both agents run in this image. The Specifier gets an empty directory.
  The controller provisions separate schema/answer artifacts as needed; this
  does not give the Specifier access to app files or tests from earlier calls.
- Builder container: workspace writable; spec and visible tests read-only;
  network on, because it must reach the model API.
- Test container: a copy of the app plus all tests; no credentials;
  `--network none`.
- Before offline build/tests, prepare dependencies in a separate credential-free
  container with network access: `npm ci --ignore-scripts --no-audit --no-fund`
  against the attempt's generated manifest/lockfile. Capture install output and
  preserve the installed dependency volume for that attempt's build/test
  containers. No agent credential or hidden tests are available during install.
  Generated app build scripts execute only afterward without network/credentials.
  Packages requiring lifecycle scripts are unsupported and receive Builder
  feedback; do not silently enable them.
- All containers: non-root user, dropped capabilities, and memory, CPU and
  process limits. Never mount the Docker socket, home folder or `runs/` root.
- Never run generated code on the host.
- This includes test discovery, import/loading, configuration evaluation and
  baseline validation. The host may parse data and copy files, but never import
  generated JavaScript/TypeScript or run generated package scripts.
- Start CLIs with an isolated configuration home and an explicit environment
  allowlist. Disable inherited plugins, hooks and MCP configuration. Agent
  containers receive only their selected runtime's credentials. Test and preview
  containers receive none, including no inherited host credential variables.
- The harness's dependencies, runner configuration and evaluation scripts are
  read-only and controlled by the factory, separate from app dependencies.
  Generated app scripts may control its build, but cannot select acceptance-test
  commands, alter discovery, or replace runner configuration. Serve `dist/` with
  the factory's static server; do not trust an app-generated test/preview script.
- Reject Specifier file paths that are absolute, escape their designated test
  directory, collide with factory files, or duplicate another normalized path.
  Host writes and copies must not follow symlinks. Exclude `node_modules`, caches,
  `.git` and prior build output before source snapshot traversal. Reject symlinks,
  hard-linked files and non-regular entries in the remaining source tree; allow
  ordinary directories and regular files only. Apply checks before reading file
  contents. Package-manager-created links remain inside dependency volumes and
  are not copied or followed by the host snapshotter.
- Keep test results in a runner-owned location, outside the writable app tree.
  This PoC does not claim resistance to adversarial generated tests or an app
  deliberately attacking the evaluator. Hidden tests are withheld from the
  Builder agent; evaluation in a shared container is not a secrecy boundary
  against application code. Record this limitation in the report.
- Document the known gap: the Builder can read its own token and has network
  access.

## Control loop
1. Validate the files, create the run folder and copy the settings.
2. Call the Specifier. Validate its schema, paths and criterion references. In a
   container, discover and load the tests using fixed factory configuration.
   Require nonempty visible and hidden inventories, every criterion covered by
   a visible test, and every title prefixed by a declared criterion ID. Reject
   skipped, fixme, focused/only and expected-failure tests; disable retries.
3. Run the generated acceptance tests against a factory-owned empty HTTP page,
   served by the harness, never copied into the Builder workspace. Each must reach an
   assertion failure about missing requested behavior, not fail because of an
   import, syntax, setup, server-start or runner error. Target smoke tests must
   pass. A passing generated test is invalid for this experiment because it
   does not demonstrate requested behavior. This negative control is not an app
   template or proof that the tests are sufficient. Allow one Specifier repair
   for invalid output/tests, with the same checks, then stop with `error`.
4. Lock the spec and tests by recording their hashes.
5. Call the Builder.
6. Stop the Builder container. Verify hashes and protected files, including
   permissions and unexpected additions at protected paths. Restore changes
   before the next attempt and log the violation. The violating attempt is
   invalid and cannot become best or satisfy acceptance. If trusted inputs
   cannot be restored, stop with `error`.
7. Snapshot the workspace without following links. Reject unsafe entries as an
   invalid attempt. Validate the generated package/lockfile and execution
   contract, prepare its dependencies, then build and test the copy. Use the
   factory runner to invoke `npm run build`, serve `dist/`, and run Playwright.
   Preserve its build artifacts and test inventory/results with the snapshot.
8. Log the result, cost and duration. Keep track of the best attempt.
9. Stop, or send a failure summary to the Builder and return to step 5.

Visible failures include the test title, expected result and actual result.
Hidden failures include only what `feedback.hidden_failures` allows.

The same immutable test inventory and target version are used for every attempt.
Do not treat missing results, discovery errors or skipped tests as passes. Build
failure and attempt-level timeouts are Builder feedback; a failing evaluator,
corrupt result file or unexpected inventory is a factory `error`. A visible
failure summary is structured from runner results. Hidden stdout, source,
stack traces, screenshots and result paths never enter Builder context; only
the configured criterion IDs, aggregate failure count, or no hidden feedback
do. App manifest/lockfile changes are allowed between attempts and retained in
each snapshot. Invalid dependencies, missing app build commands and app-caused
install/build failures are Builder feedback; registry outages and broken factory
tooling are infrastructure errors. Log the diagnosis rather than treating either
as a test assertion. Complete artifacts remain available in the run directory.

These checks establish structural coverage and observable baseline failures,
not proof that a test captures the user's intent or that hidden tests add no new
requirements. That semantic fidelity is an assumption to examine in the slice's
spec/test review, and a limitation to state in the report.

### Ranking, acceptance and stop decisions
- An evaluable attempt has no integrity violation and has trustworthy install/
  build results and, when the build succeeds, test results. An app-caused install
  or build failure ranks as build failure: do not run acceptance tests; record
  zero passed against the locked totals and mark tests `not_run`.
- Rank evaluable attempts lexicographically by: build success, visible passed
  count, then hidden passed count. Keep the earlier attempt on a tie. Counts are
  comparable because the inventory is locked. Invalid attempts are never ranked.
- Improvement means strictly exceeding the previous best rank. The first
  evaluable attempt establishes the best. Each subsequent tie, regression or
  invalid/failed/timed-out attempt increments the no-improvement counter; a
  strict improvement resets it, including the first evaluable attempt.
  Invalid/failed/timed-out attempts before the first evaluable one increment it.
- Every started Builder call consumes one attempt, even if it fails or times
  out. A failed call's partial workspace is not an evaluated candidate; log it
  and retry only if limits allow. Specifier calls do not consume Builder attempts.
- `complete` requires a successful build and every locked test passing.
  `accepted_with_issues` requires the configured thresholds, valid test results
  and the build if `build_must_pass` is true. A build failure cannot satisfy
  acceptance because its tests have not run. For this browser-app target, require
  `build_must_pass: true`; do not offer a setting the runner cannot honor.
- After a fully evaluated attempt, apply precedence: factory/integrity recovery
  error, `complete`, `accepted_with_issues`, `time_limit`, `budget_limit`,
  `attempt_limit`, `stuck`. Acceptance may use an attempt already completed when
  a limit is reached; exceeding a deadline before evaluation completes cannot
  produce acceptance. Check time and budget again before every agent call.
- After an invalid or failed attempt, apply the same limits without acceptance.
  A test-container timeout makes the attempt ineligible for ranking; preserve
  partial diagnostics as such. Interruption stops the loop immediately with
  `interrupted`, unless a factory cleanup failure requires `error`.
- The stuck rule applies once `stuck_after_attempts` consecutive attempts have
  failed to improve. Its counter starts at zero.

### Final status
- `complete`: the build and all tests pass
- `accepted_with_issues`: thresholds met, with failures listed
- `stuck`, `attempt_limit`, `budget_limit`, `time_limit`
- `error`: the factory itself failed
- `interrupted`: the user stopped the run; cleanup and partial reporting succeed

Copy the best evaluable attempt to `output/`, whatever the final status. If none
exists (for example, specification failed), leave `output/` absent and report
`no evaluated output`. If the best attempt did not build, retain its source for
inspection but mark it unservable. A report must not imply that output exists or
works merely because a run folder exists.

Write state atomically at stage boundaries and finalize a report for every
created run, including errors and handled interruptions. Record the original
failure if reporting or cleanup also fails. Crash recovery/resume is out of
scope; a later `report` must identify an unfinished run rather than invent a
terminal status. Reports include the selected attempt, scores, assumptions,
known failures, pricing provenance and isolation limitations.

### Run progress
The interactive session renders progress from the same controller state/events
used by secondary automation output, so it is truthful by construction:
- Step: `Specifier → locking spec → Builder attempt 2/5 → building → testing`.
- Scoreboard: `visible 7/9 · hidden 3/5` for the current attempt, plus best so far.
- Budget consumed vs caps: `elapsed 12m/90m · $1.40/$5.00 · attempt 2/5`.
- Heartbeat: surface high-level events from the runtime JSONL stream (turn
  started, tool-use count) so a multi-minute agent call never looks hung.

No countdown ETA: predicting when the Builder succeeds is unknowable, so we show
**runway** from attempt/time limits and remaining accounting allowance instead —
`runway: ≤3 attempts · ≤78 min · $3.60 allowance`.
Once a couple of attempts finish, we may add a clearly-labeled estimate from the
running average (`~4 min/attempt, ≤~12 min left`), never a single confident number.

Cost on the line shows settled amounts from completed calls. While a call is
running, label its cost as pending unless Phase 0 verifies incremental usage
that supports a clearly marked estimate. Never imply final-event cost is live
telemetry. Mark token estimates with an asterisk (`$1.40*`), identify unknown-cost
reserves separately, and label dollar runway as accounting allowance rather
than a guaranteed spend ceiling. A `--quiet`
flag drops the live line to one status update per attempt for non-interactive/CI
use; `log.jsonl` is written the same way regardless.

## Interactive CLI and operator experience
The primary entry point, from the factory project directory after dependency
installation, is:

```sh
npm start
```

Define `start: tsx src/cli/index.ts` in package.json. No subcommand, request file,
shell quoting, linked global executable or generation flags are required.

```text
npm start
  -> Checking readiness: configuration, Node/npm, runtime/account, Docker/image
  -> Ready: New app | Recheck readiness | Exit
  -> New app: Describe the app you want to build
  -> Operator types a natural-language line and presses Enter
  -> Same terminal shows the autonomous generation loop
  -> Result: status, app/artifact paths and known failures
  -> New app | Back to menu | Exit
```

The operator interacts during startup and request entry. Once a nonempty request
is submitted, the controller runs without operator questions or approval steps.
Normalize the NL line to the request schema and save request.yml in its run
folder; derive its name/slug locally. Escape before submission returns to the
menu without starting a run or spending model usage. Reject empty input inline.

Readiness has checking/ready/blocked states and never calls a model just to show
the menu. Show individual prerequisite results and an actionable remedy. A
blocked prerequisite disables New app; keep Recheck readiness and Exit usable
in the same session. Do not auto-install tools, build images, change accounts or
start interactive auth. Revalidate prerequisites that may have changed before
starting generation. Render results and recoverable run failures in the same
session, allowing another app request; there is only one active run at a time.

### Stack and implementation reference
Use the interactive stack observed in `thesis-cli`: TypeScript/Node, React
19.3.1, Ink 8.0.0, ink-text-input 6.0.0, tsx and Zod schema validation. Its
package.json declares Node >=24.24.0 <25; align the factory's engine requirement
and check it at startup. Record the reference versions at implementation time;
do not introduce a second terminal UI framework or custom ANSI/readline engine.
`thesis-cli` currently starts its interactive UI through its chat command; we
reuse its stack and UI patterns while making `npm start` the factory entry.

Read these local references during implementation:

- `thesis-cli/package.json` and `tsconfig.json` for dependencies and TSX setup.
- `src/cli/ui/document_library.tsx` for menu/form/progress/error state handling.
- `src/cli/ui/chat.tsx` for input, scrollback and busy-state presentation.
- `src/cli/ui/theme.ts` and `src/cli/interactive.ts` for theme/NO_COLOR and TTY.
- `src/core/preflight.ts` and `src/cli/index.ts` for startup checks/dispatch.

Build a small React/Ink view state machine: readiness -> menu -> request ->
running -> result. Keep it separate from the controller's generation state.
The controller emits typed events; UI handlers cannot schedule arbitrary agent
turns. Use arrow/Enter navigation, ink-text-input, Escape for back before a run,
and clear keyboard hints. While running, replace the editable input with status
and handoff messages. Preserve terminal scrollback; honor NO_COLOR, sanitize
agent text for terminal display, and restore terminal mode on every exit path.
Pipe child runtime stdin/stdout/stderr through the process wrapper; the Ink UI
retains terminal ownership and receives typed progress events, not raw child output.
Handle both raw-mode Ctrl-C keystrokes and process signals through shared
cancellation/cleanup rather than exiting before children are stopped.

When a run ends, show its actual outcome in the result view without terminating
the session. Normal menu Exit returns 0; Ctrl-C exits with 130 after cleanup,
SIGTERM with 143. Startup failure that prevents rendering returns 2. Per-run
statuses remain in saved artifacts even when the operator starts another run.

For non-TTY/CI sessions, never start interactive input or hang waiting for it;
print help directing the caller to explicit automation commands. `--help` itself
needs no runtime/auth/Docker and makes no paid calls.

### Secondary automation conventions
These support scripts and CI; they do not define the operator's primary flow.

- Entry parses optional argv with `node:util` `parseArgs`, dispatches explicit
  commands and lazy-imports command modules. With no command, open the Ink
  session when attached to an interactive terminal; `--help` bypasses readiness.
- A command-specific `runPreflight` fails fast with a clear message. `validate`
  needs only local configuration/schema checks; `report` needs only saved
  artifacts. `run` checks Node, Docker, the selected container image/runtime
  versions and configured auth. `open` checks Docker and servable output but
  requires no agent runtime or auth. Offline inspection must remain possible.
- The runs root is env-overridable (`FACTORY_RUNS_DIR`, default `runs/`), the way
  thesis-cli uses `THESISCLI_CACHE_DIR`. `runs/active.yml` records the most
  recent run id so `report`/`open` work with no argument.

### Run ids and folder names (`ids.ts`)
Each run gets its own folder named `<id>-<slug>`:
- `id`: short, URL-safe, collision-resistant — 6 chars of base32 (Crockford)
  from random bytes, e.g. `k3f9za`. Not a content hash (thesis-cli uses sha256;
  we want something short and typeable).
- Create the run directory exclusively and retry with a new ID on collision;
  IDs must be unique across the runs root, independent of slug. Bound retries
  and fail clearly if unique creation fails. Concurrent factory runs are outside
  this PoC's scope.
- `slug`: human-friendly, kebab-cased from the request `name` (or derived from
  the NL line when no name is given), e.g. `habit-tracker`.
- Example: `runs/k3f9za-habit-tracker/`. The `id` alone is enough to address a
  run in `report`/`open`.

## Secondary automation commands
- `factory run "<natural-language request>"`: accepts a raw NL line,
  derives a request (name/slug and target default `browser-app`), creates the run
  folder, then enters the autonomous loop ("machine activation") and builds the
  app end to end with no further input.
- `factory run <request.yml>`: same loop from a full request file (name, target,
  expectations, out_of_scope).
- `factory validate <request.yml>`: check files without calling an agent
- `factory report [<id>]`: show the report (defaults to the active run)
- `factory open [<id>]`: serve the app from a container on 127.0.0.1

For `run`, an argument ending in `.yml` or `.yaml` is always a request path;
missing files are errors. Other arguments are raw text. `--request <path>` and
`--text <text>` provide explicit disambiguation and are mutually exclusive.
Derive raw-text slugs locally and deterministically, without an extra agent call.
Sanitize and bound slug length; fall back to `app` if no slug characters remain.

## Inspecting the result
Docker is only the execution sandbox; generated files are never trapped inside
it. Three ways to inspect a run:
- **Read the code on the host.** The Builder writes to a host folder bind-mounted
  into the container at `/work/app`; that folder is `runs/<id>-<slug>/workspace/`
  (and `output/` for the best attempt). Open it in an editor, diff it, grep it —
  no Docker needed. The container runs the code; it does not hold it.
- **Use the app.** `factory open <id>` starts a throwaway container that serves
  the saved `output/dist/` through the factory's static server, bound to
  `0.0.0.0` inside the container and with the port published to loopback only
  (`-p 127.0.0.1:5173:5173`), non-root, no credentials mounted. It prints
  `http://127.0.0.1:5173`. It serves the `output/` copy, not the live workspace.
- `open` uses the selected attempt's saved build artifact and pinned image; it
  does not rebuild or call agents. Refuse missing/failed builds with a clear
  message. Use a dedicated preview network with the port published to host
  loopback only; verify its behavior in Phase 0 and document any outbound access.
  The test container's `--network none` requirement does not apply to preview.
  Stop and remove the preview container on interruption or exit. A busy port
  produces a clear error; configurable preview ports can be added later.
- **See what happened, offline.** `report.md`, `spec.md`, `tests/visible/`,
  `attempts/<n>/`, and the Playwright traces/screenshots/video from the test
  container are all plain files under `runs/<id>-<slug>/`.

## Phases

### Phase 0: Check the assumptions
- Check the Node, Docker, Claude Code and Codex versions, and the auth mode for
  each runtime I use.
- Confirm every flag above against each installed CLI. Record any flag that
  differs or is missing (especially Codex sandbox, `--output-schema`, and
  whether it reports cost) instead of working around it.
- Verify Builder tool permissions, Specifier tool prevention, no inherited MCP,
  fresh sessions, effort/turn limits and terminal event/cost/usage shapes. Pin
  verified CLI/image versions and retain small sanitized event fixtures for
  adapter tests. Test unsupported capability handling before implementation.
- Claude: make one minimal call with `--json-schema` and `--tools ""` together.
- Codex: make one minimal `codex exec --json` call with `--output-schema` and
  confirm the final event is `turn.completed` and the answer file is written
  and validates against the input schema.
- For each runtime, make one minimal call from inside a container using the
  chosen auth.
- Establish an isolated credential provisioning method, the exact pricing/token
  accounting contract, and preview networking behavior. Container probes may
  use a minimal provisional image; building the final image remains Phase 2.
- Write the results to `docs/findings.md`.

**Done when:** the minimal call for every configured runtime succeeds and any
needed plan changes are listed. Unverified flags and unresolved boundary
violations are blockers for the affected runtime, not implied guarantees. Full
two-runtime support requires both adapters to be verified; the vertical slice
may explicitly select just one.

### Phase 1: Skeleton and config
- Create the project, React/Ink CLI shell, `npm start` entry, readiness/menu/NL
  request flow, YAML loading, validation and run folders. Match the thesis-cli
  stack; keep the UI wired to injected controller events until generation exists.

**Done when:** `factory validate` accepts the example and gives clear errors for
a missing field, an unknown target, an invalid limit, unsupported runtime
settings and missing Codex pricing. `validate` and `report` work without Docker
or agent credentials, and request-path/text dispatch is unambiguous.
Also check `npm start` opens readiness then the menu, missing prerequisites block
New app with Recheck available, and a submitted NL line becomes a normalized YAML
request for the controller. Escape, NO_COLOR, non-TTY handling and terminal
restoration work. No agents are called merely by startup or menu navigation.

### Phase 2: Sandbox and test runner (no agents)
- Build the runtime/evaluator image, empty-page negative control, dependency
  preparation stage, static server and test runner. No app starter is created.
- Hand-write one working app and one broken app as fixtures.
  These are evaluator fixtures only; neither is given to the Builder.

**Done when:** the working app passes, the broken one fails with readable
messages, and the test container has no network or credentials.
Also verify that dependency preparation has network but no credentials/tests,
and build/test containers can reuse its installed packages without network.
Discovery/loading happen only in Docker; harness configuration/dependencies
cannot be changed by the Builder. App dependencies and manifests can change
between attempts. Unsafe source entries are rejected without traversing
`node_modules`, and setup errors cannot masquerade as baseline assertion failures.

### Phase 3: Control loop with fake agents
- Implement the loop, stop rules, budget tracking, locking and report using
  scripted fake agents, so this phase costs nothing.

**Done when:** automated tests reach every final status, tampering is caught,
the best attempt is kept, and hidden test content never reaches the Builder.
Cover ranking/ties, stop precedence, no output before an evaluable attempt,
zero/skipped/unexpected test inventories, deadline/container cleanup,
unknown-cost accounting and partial reporting. Use fake runtimes and fixtures;
no paid calls are required for these checks.

### Phase 4: Real Specifier
- Write its prompt and connect it, including the checks and one repair.

**Done when:** the example request produces a spec and valid tests that fail on
the empty-page negative control. Show me the spec before continuing.

### Phase 5: Real Builder
- Write its prompt and connect it for a single attempt.

**Done when:** one attempt produces an app that is built and tested, with its
cost logged, and the Builder cannot see the hidden tests.
Confirm it started with no app files, generated its manifest/lockfile and build
setup, and its chosen dependencies were installed independently for evaluation.

### Phase 6: Full run
- Run the example through `npm start` -> New app -> NL input -> autonomous run ->
  result in the same session. Finish secondary `factory open` and the README.

**Done when:** the run ends by itself with a correct status, and the report
shows attempts, pass rates, cost, known failures and the Specifier's
assumptions.
Verify offline reporting, unavailable/failed-output handling, serving the saved
build from a credential-free container, and preview cleanup. Compare the real
run's observed behavior with the vertical-slice findings and this reference plan.
Verify a second New app can be started without relaunching the CLI and Ctrl-C
cleans up the active run and restores the terminal. Primary README instructions
start with `npm start`; automation commands are documented separately.

## Out of scope
Other execution targets, parallel agents, a third agent, deployment, backends,
system-package installation, dependency lifecycle scripts, reusable component
catalogs and visual design quality. App scaffolding and npm dependencies are
generated by the Builder during a run and are explicitly in scope.
