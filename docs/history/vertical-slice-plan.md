> **Historical document.** It records earlier planning and does not describe current behavior.
> See the [README](../../README.md) for what Machina does today.

# Software Factory: agent orchestration PoC

## Purpose
Test how two agents communicate and collaborate under a small deterministic
controller, launched through a usable command-line interface and connected to
real agent CLIs. A real app gives the conversation something concrete to
produce; the orchestration, CLI integration and handoffs are the experiment's
primary deliverables.

This replaces the earlier evaluation-focused slice. The full reference remains
[plan.md](./plan.md); both plans use the same interactive CLI stack. This slice
deliberately adds clarification and review by the Specifier and defers its
generated-test pipeline. These are
experimental differences, not completed full-plan phases.

Docker and container isolation are also deferred. This slice invokes the user's
installed runtime on the host with its existing account login. Generated code
and build commands execute locally as part of this explicitly local experiment;
the full plan's container-only execution rule does not apply to this slice.

Remaining effort after A1 at the 2026-12-15 implementation checkpoint:
approximately 14–24 focused hours (2–3 working days) with one developer using an AI coding
agent. The phase estimates below include integration fixes, validation and
results documentation. They assume the runtime capability and accounting
blockers can be resolved within this scope; external fixes and time waiting for
decisions are excluded. Re-estimate after the first real runtime handoff.
This is an engineering estimate, not a deadline or a guarantee that generated
apps meet every requirement. Record blockers and incomplete runtime acceptance
explicitly.

## What we want to learn
- Does a concise Specifier contract give the Builder enough context to act?
- Can the Builder identify ambiguity and get a useful answer from the Specifier?
- Does the Specifier's review give actionable corrections tied to the contract?
- Can a fresh Builder session use those corrections and retained app files?
- Can ordinary code route these exchanges, bound the work and explain its stop?

## The smallest complete interaction
```text
npm start -> readiness -> New app -> operator enters NL request
     |
Controller -> Specifier: define the contract
     |
Controller -> Builder: implement the contract
     |             |
     |             +-> clarification question
     |                    |
     |             Controller -> Specifier: answer
     |                    |
     |             Controller -> Builder: continue
     |
Controller: run a basic install/build check
     |
Controller -> Specifier: review source, build result and Builder summary
     |
     +-> accepted + build passed -> finish as agent-reviewed
     |
     +-> revisions -> Controller -> Builder: correct these issues
                          |
                    check and review again, within limits
```

Only two agent roles exist. The Specifier also acts as reviewer; no third agent,
parallel execution, free-running conversation or agent-controlled scheduling.
All exchanges pass through the controller and are saved for inspection.

## Agents and messages
Support Claude Code (`claude`) and Codex (`codex`), selected through
`runtime: claude | codex` in settings.yml, following resume-tool's local CLI
selection pattern. Use one selected runtime for both roles throughout a run.
Mixed-runtime roles, automatic fallback and runtime switching within a run are
deferred. Verify only the flags/auth this slice uses for each runtime.
Invoke the installed executable and reuse
its existing local login; do not introduce token generation, credential copying,
an alternate configuration home or a login manager. No runtime adapter framework
or model/effort matrix. Reuse the Python transport described below instead of
porting it to TypeScript. Use supported flags to suppress customizations while
retaining account authentication, and record the controls used. Follow resume-tool
with role-appropriate permissions, explicit instructions and post-call rejection
of forbidden tool/delegation activity. Do not promise that every runtime tool is
unavailable before execution. Start a fresh session for every call. App
files and explicit controller-provided messages supply continuity.

### Specifier
First receives the user's request and the minimal execution contract. Returns:
- A concise spec with stable criterion IDs such as AC-01 and AC-02.
- Explicit assumptions about ambiguity and the expected interface/behavior.

On a Builder question, receives the original request, current spec, prior
clarifications and the question. Returns an answer referring to criterion IDs.
Clarifications explain existing scope; they cannot add user requirements. Save
answers as an append-only addendum and include them in all subsequent contexts.
If answering requires changing scope, return `blocked` with a reason and stop
for later user review; do not prompt inside the run.

On review, receives the same contract/addendum, the Builder's summary, the
factory's install/build result and a bounded source bundle assembled by the
controller. Returns `accepted` or `revise`, with evidence and criterion-linked
issues. Each criterion is marked `met`, `unmet` or `uncertain`; acceptance
requires all `met`. If important evidence is absent, request revision or report
uncertainty rather than inventing an observation. Source review cannot prove
browser behavior. Instruct the Specifier to use only delivered context and call
no tools. Use read-only permissions where available and reject a reply if runtime
events show tool execution or delegation. This detects reported violations after
the call; it does not prove that execution was prevented.

### Builder
Receives the request, spec/addendum, current workspace, and previous review and
build diagnostics when available. It can edit app files and run local commands
with the run workspace as its working directory and the runtime's verified tool
permissions. Returns one of:
- `ready_for_review`: implementation summary, changed files, commands it ran,
  claimed outcomes and any known gaps.
- `question`: one focused clarification question tied to a criterion.
- `blocked`: a concrete obstacle it cannot resolve within the contract.

A question yields control to the controller; it does not launch another agent.
The next Builder call receives the answer and retained workspace. Builder claims
are labeled self-reported and kept separate from factory-observed results.

### Controller
Use a small TypeScript state machine with explicit role-specific output schemas.
Validate each returned message before routing it. A nonzero process exit,
missing success terminator, invalid output or runtime failure ends with `error`;
no automatic format-repair/retry subsystem in this slice.

The controller constructs each prompt, assigns message IDs and records sender,
recipient, purpose, parent message IDs, context artifacts and structured reply.
Persist the exact delivered prompts and replies, not just summaries. Raw runtime
JSONL is a diagnostic artifact; a readable transcript shows the actual handoffs.
A message being well-formed does not establish that its claims are correct.

## Concrete app task
Use the habit-tracker request from the full plan: add habits, mark completion
today, show streaks, persist across reloads and visibly reject empty names.
The Specifier must surface assumptions about dates and streak behavior.

The first Builder workspace is completely empty. The AI chooses the framework,
packages, file layout and implementation. No starter template, default component
set or preset app dependencies. A reusable component set is a future generation
constraint, not a prerequisite for this experiment.

Keep one small execution contract: locally installed Node/npm, generated
package.json and package-lock.json, `npm run build`, and a static app emitted to `dist/`.
No backend or system-package installation. App manifests, configuration and
build scripts belong to the Builder and can change between revisions.

## Basic execution check and review evidence
After `ready_for_review`, wait for the Builder process to exit and copy a source
snapshot without node_modules, caches, .git or prior build output. Do not follow links;
reject linked or special source entries before reading them. Dependency links
remain in excluded dependency directories and are not copied by the snapshotter.

In a separate local check directory for that snapshot, install dependencies with
`npm ci --ignore-scripts --no-audit --no-fund`, then run `npm run build`. Packages
requiring lifecycle scripts are unsupported for this initial experiment. Run
these as ordinary child processes with the check directory as cwd. Network
access is available; fully offline evaluation is deferred. Do not deliberately
forward model credential environment variables to build processes. This does
not isolate generated code from host files, stored credentials or the network.
Save the command, exit status and bounded logs as factory-observed evidence.
A missing build contract or app-caused install/build failure becomes revision
feedback; a factory/runtime failure ends the run as an error.

The source bundle includes a file inventory, manifest/lockfile references and
relevant text source/config files under a fixed 100,000-character input budget.
Record exactly what was included and omitted. Prioritize entry points and app
logic; never include dependencies, credentials or raw runtime logs. If the
review cannot assess a criterion with the available evidence, mark it uncertain.
Do not add a source retrieval or context-management framework for this slice.

An accepted agent review plus a passing build produces `agent_reviewed`, not
`complete` or `verified`. There are no generated acceptance tests, hidden tests,
pass-rate scoring or baseline negative control in this slice. Functional success
remains unverified until separately observed. After the run, use a small factory
static-server helper to inspect saved dist/ locally, bound to 127.0.0.1 only.
Stop the server on exit; no rebuild or agent call during preview. Record manual
observations separately; they never retroactively change the agent's transcript.

## Bounds and stopping
Keep settings in YAML and expose only:
- Runtime: `claude` or `codex`, shared by both roles for a run.
- Model: runtime default for both roles; reuse the runtime's existing login.
- At most 3 completed implementation/review cycles.
- At most 2 clarification exchanges across the entire run.
- 10 minutes per agent call, 45 minutes overall, 5 minutes per install/build check.
- A $5 best-effort threshold on the known runtime-reported cost subtotal,
  including specification, clarification and review calls. Subscription-backed
  calls may continue with unknown dollar cost under the call/time limits.
- A 30-second cleanup grace period; OS-enforced memory/CPU/process limits are
  deferred with Docker rather than presented as guarantees of local execution.

Validate positive limits. Each Builder invocation is either a bounded question
or a ready-for-review submission, so total calls are bounded by these counters.
After the question limit, any further question ends at `limit_reached`; never
force an agent to invent an answer. A completed review consumes one cycle even
when it requests changes. An implementation or check timeout stops the run;
do not add automatic retries.

Status is one of `agent_reviewed`, `limit_reached`, `blocked`, `error`, or
`interrupted`. Store the specific stopping reason. Stop after accepted review
and passing build, exhausted cycles/questions/time/budget, a blocker, an error,
or interruption. Check remaining limits before every agent call and local check;
bound each timeout by remaining run time. Do not claim acceptance after a
prematurely terminated check or review.

Stop starting calls when the known reported-cost subtotal leaves less than
$0.25 of the allowance. Preserve each missing amount as unknown and keep the
aggregate dollar total unknown if any attempted call has unreported cost. Also
report the known subtotal, unknown-cost call count, actual call count and call
limit. Do not substitute a token-price estimate or zero. Unknown cost alone does
not block a subscription-authenticated run: enforce call counts and timeouts.
A2 permits at most two agent invocations, one Specifier and one Builder, without
retries. B's cycle/question counters bound total agent invocations to at most
`1 + 2 * cycles + 2 * questions` (11 under the maximum settings). Runtime budget
flags remain additional controls where available. Unknown charges mean the
threshold cannot establish a hard dollar ceiling; state this in the report.
This parity policy was explicitly accepted by the operator after the first A2
attempt and supersedes the original stop-on-unknown accounting rule.
Run agent/check/preview processes in tracked process groups and terminate their
children on timeout or interruption. Do not claim cleanup succeeded if a tracked
process remains alive. Detached processes outside those groups are a known
limitation of this local PoC; do not build a host process supervisor.

## Interactive operator CLI
The required entry point is simply:

```sh
npm start
```

After the one-time factory dependency setup, this opens a persistent interactive
terminal session. Define `start: tsx src/cli/index.ts` in package.json. No request
file, subcommand, `--text`, shell quoting or globally linked executable is needed.
The acceptance path is the UI below, not direct internal calls or a one-shot
`npm run factory -- run ...` command.

```text
Software Factory
  Checking configuration…
  Checking Node/npm…
  Checking local runtime and account readiness…

Ready
  > New app
    Recheck readiness
    Exit

Describe the app you want to build:
> A habit tracker with daily completion, streaks, and persistence

Specifier: defining the contract
Builder: implementing — cycle 1/3
Builder -> Specifier: clarification requested
Specifier -> Builder: clarification answered
Checking: install/build
Specifier: reviewing
Builder: revising — cycle 2/3

Result: actual status and stopping reason
Run directory · Transcript · Report · Build/preview availability
  > New app
    Back to menu
    Exit
```

The statuses above illustrate the flow, not promised outcomes. New app opens a
focused ink-text-input field; submitting a nonempty NL line revalidates readiness
and then runs the Specifier to produce the contract (one paid call). The operator
then sees the model-derived scope and an approximate time estimate and must choose
Proceed before any Builder/build work; Proceed reuses that same contract (no second
Specifier call), and Edit/Esc discards it (the contract call is still recorded and
the run ends interrupted). This operator-requested confirmation supersedes the
earlier "submitting starts the machine immediately" behavior and the no-paid-call-
before-commit guarantee is narrowed to "no paid call before the contract"; readiness,
menu navigation and empty input still make no paid call. The pre-flight estimate is
a bounded approximation derived from the contract scope, prior-run durations and the
slice limits — not the live percentage/ETA dashboard that remains out of scope. Save
the request as request.yml in the normalized shape and derive a name locally without
a model call. Empty input gets an inline error; Escape before submission returns to
the menu without creating a run or paid call. YAML remains the factory
settings/artifact format and fixture input, not required operator preparation. Keep
settings.yml as the default, honor FACTORY_RUNS_DIR, and allow switching the runtime
in-session from the menu (session-only, never silently).

### Use the thesis-cli stack and interaction patterns
Match `thesis-cli`: TypeScript on Node, React/Ink,
ink-text-input and tsx, with Zod for schemas and TypeScript NodeNext/react-jsx.
The inspected reference uses React 19.3.1, Ink 8.0.0, ink-text-input 6.0.0 and
Node >=24.24.0 <25. Align the engine/dependency requirements, record versions and
provide the same normal Node setup guidance; do not build an installer.
This is the factory's terminal UI stack, not a restriction on generated apps.

Use its `src/cli/ui/document_library.tsx` menu/form/progress states,
`src/cli/ui/chat.tsx` input/scrollback/busy presentation, `src/cli/ui/theme.ts`
NO_COLOR styling, `src/cli/interactive.ts` TTY detection, and startup/preflight
patterns. Its current interactive entry is a chat command; the factory exposes
these patterns directly through npm start. Do not import its database, PDF/RAG
or Ollama architecture, or add a separate prompts/terminal UI framework.

Use a small Ink view state machine: readiness -> menu -> request -> running ->
result. Keep it separate from the orchestration controller. Subscribe to typed
controller events; UI components display state and submit/cancel requests rather
than scheduling agent turns. Use arrow/Enter menu navigation, Escape for back
before a run, clear keyboard hints, terminal-safe text and NO_COLOR support.

### Readiness and session behavior
At startup show checking/ready/blocked per prerequisite: valid settings, local
Node/npm, Python and bridge dependencies, selected installed runtime and its
existing account login, plus a writable runs
location. No Docker check, token generation, paid model request, auto-install or
interactive login. Missing/expired login gets an actionable normal local-login
instruction. An uninstalled unselected runtime must not block New app. Never
silently switch runtime, account or API key. Record probe findings for both
runtimes separately.

When blocked, disable New app but keep Recheck readiness and Exit available in
the same session. After the operator fixes a prerequisite, Recheck can enable
New app without relaunching. Revalidate readiness immediately before starting a
run and preserve the draft if a prerequisite changed. No agent calls happen
merely through startup, menu navigation or empty-input validation.

Once submitted, generation runs autonomously in this session. Do not ask the
operator to mediate agent questions. Show actual stages, cycle/question counts,
short question/answer/review messages, and elapsed time; full messages and raw
runtime events remain saved. Replace editable input with status while busy.
Allow only one run at a time. No percentage/ETA dashboard is needed.

After success, blocking, limits or a handled run error, show the result in the
same UI with artifact paths and known gaps, and allow New app or return to the
menu. Reuse the session, not the previous app's workspace or agent context.
Preview remains the small local helper; app history and report-browser screens
are deferred. Normal menu Exit returns 0; individual run statuses remain in the
report rather than terminating the session with their exit codes.

Raw-mode Ctrl-C is a layered back/cancel rather than an immediate exit: while work
is active it cancels that work (terminating tracked process groups and saving
available partial artifacts) and returns to the result in the same session; when
idle it backs out one layer (result→menu, request/confirm→menu) and exits 130 only
from the top menu. A second Ctrl-C while a cancel is in progress force-exits 130 so
the operator is never trapped. OS SIGINT/SIGTERM delivered as real signals (e.g.
kill) still terminate through the same cleanup path, returning 130/143. Terminate
tracked process groups, unmount Ink and restore terminal mode even on errors; do not
copy a hard-exit handler that skips child cleanup. Startup failures that prevent
rendering return 2.

Keep node:util parseArgs only for minimal startup options/help.
`npm start -- --help` prints usage without checking auth or making paid calls. In non-TTY/CI,
show an interactive-terminal-required message and exit 2 instead of waiting for
input. Direct run/file/text automation commands and their per-run exit codes
are deferred to the full plan; they are not needed for this operator experience.

## Agent CLI integration
Actually invoke the selected runtime CLI locally for every Specifier/Builder
call; prompt files or simulated replies alone do not satisfy this deliverable.
Keep the controller and Ink UI in TypeScript. Use a small Python subprocess
bridge for runtime integration, copying and adapting the existing Python code
from `resume-tool` instead of rewriting it
in TypeScript. Vendor the required code into this repository; do not import
from the sibling checkout at runtime. Record source paths and the source
revision or file hashes so the reused implementation is traceable.

Reuse these focused pieces:
- `ui/authoring_process.py`: streaming capture, stdin delivery, timeouts,
  cancellation and owned process-group cleanup.
- `ui/authoring_execution.py`: Claude/Codex argv construction, fresh-session
  options, structured reply extraction and final-event validation.
- `ui/provider_contract.py`: only the strict-schema rules, version recording
  and structured provider-error extraction needed by the role schemas.
- `ui/usage.py`: token normalization and preservation of unknown usage/cost.
- Relevant fixtures and checks from `tests/test_authoring_process.py` and
  `tests/test_provider_contract.py`.

Extract these from resume-specific imports, prompts, reference catalogs and
stage pipelines. Do not copy the whole authoring framework or introduce its
dynamic-field codecs when simple fixed role schemas suffice. Keep Python
dependencies explicit and provide normal local setup instructions; no Python
installer or environment manager is part of the slice.

The bridge accepts one JSON request on stdin per invocation: selected runtime,
role, exact prompt, output schema, workspace, artifact paths and the
controller-assigned timeout. Its stdout is a small versioned JSONL protocol
with typed progress/process-ownership events and exactly one terminal process
result. Capture raw runtime stdout/stderr separately; never mix them into the
protocol. Return exit state, runtime success/error terminator, structured reply,
usage, nullable reported cost and artifact references. Malformed bridge output,
a missing terminal result or bridge failure ends the run as `error`.

The TypeScript controller owns routing, role validation, counters, budget and
artifact policy. The bridge executes one call and never schedules another role,
retries, repairs output or chooses a fallback runtime. TypeScript validates the
bridge envelope and role reply before continuing. Keep runtime parsing and
telemetry normalization in Python rather than duplicating them in TypeScript.

Use the reused process wrapper with explicit argv and prompt delivery, verified
structured-output settings and role permissions, streaming stdout/stderr capture,
process exit handling, cost extraction and cancellation. Do not interpolate
prompts or user text into shell commands or put credentials in logged argv.
Pipe runtime stdin/stdout/stderr through the wrapper; never give a child runtime
interactive control of the terminal or let its output corrupt the Ink session.
Forward cancellation/signals from TypeScript to Python; Python terminates and
reaps its owned runtime process group within the controller's cleanup grace.
Report ownership early enough for TypeScript to attempt cleanup if the bridge
crashes. Verify cleanup across both layers, including descendants; killing only
the Python bridge is insufficient.

Reuse the runtime's stored authentication without reading, copying or recording
credential contents. Record the selected executable and version. Honor verified
runtime permission controls; cwd alone is not a filesystem access boundary.
The copied authoring commands disable Claude tools and use Codex read-only mode.
Adapt permissions separately for each role: instruct the Specifier not to use
tools and reject reported tool activity; allow the Builder app editing and local
commands. Use Codex read-only/workspace-write sandboxes respectively and disable
Claude Specifier tools where supported. Reject reported delegation, MCP or other
forbidden activity for either role. These are runtime permissions plus post-call
validation, not proof that forbidden execution could never occur. Record the
customization controls and preserve stored-account authentication; copied flags
are starting points, not proof of compatibility.

The wrapper returns a normalized process result to the controller, which validates
the role's reply and decides the next call. No role may spawn another agent or
select a new CLI invocation. Verify both CLIs' actual success/error event shapes
and never equate a zero process exit alone with a valid agent reply. Record the
tested runtime version in findings and each run, and retain sanitized event
fixtures for focused parsing checks. Use the user's installed version; do not
add an installation/version manager or runtime adapter framework to this slice.

## Run artifacts
Use a unique run directory and print its path. Save request/settings copies,
spec/addendum, messages and exact prompts, source snapshots per review cycle,
check results, raw runtime events, a readable transcript, and a final report.
Factory settings/state use YAML, event logs use JSONL, and tool-required schemas,
answers and manifests may use JSON. Keep secrets out of saved artifacts.

Keep the latest workspace and identify the latest reviewed source snapshot.
Save its build artifact if available; no best-attempt ranking or output-copy
subsystem is needed. Reports distinguish latest workspace from reviewed source
and never present a stale built snapshot as the latest implementation.

Report the stop reason, each handoff, questions/answers, review issues, observed
build outcome, self-reported agent claims, cost/unknown amounts and elapsed time.
Do not equate reviewer approval with independent functional correctness.

## Local execution boundaries and limitations
Use a dedicated run workspace, separate from factory source. Pass only the
role-appropriate context and use verified runtime tool/permission controls.
The Specifier is instructed not to use tools, with read-only permissions where
available and post-call rejection of reported activity. The Builder is instructed
to edit only its app workspace. Keep contract/transcript artifacts outside that workspace
and detect changes to them before proceeding. Directory separation, instructions
and hashes help diagnose mistakes; they are not an OS security boundary.

Generated commands run with the user's local privileges and can potentially
access host files, credentials and network. Ignoring dependency lifecycle scripts
does not make the generated build script safe. Docker isolation, credential-free
execution, adversarial containment and hard resource enforcement are explicitly
unverified/deferred. State these limitations in the README and run report.
Never use permission-bypass flags to make an unattended call work; unsupported
permission behavior is a blocker to report. No container, Docker installation or
separate container-auth setup is required to implement or run this slice.

## Two implementation milestones
Implement one milestone at a time, show its checks and stop for approval before
the next. There are no user approval steps inside a factory run.

### Phase definitions and acceptance evidence

Use four phases within the two milestone gates. "Code exists", "automated
checks pass", and "observed with real agents" are separate claims. A phase is
done only when its required evidence is saved and linked in the phase report.
A blocker leaves the affected criterion incomplete; documenting it is not a
passing result. Completion of the whole slice requires acceptance evidence for
both Claude and Codex. App defects are permitted when honestly recorded; broken
handoffs, missing evidence and unsupported runtime requirements are not.

| Phase | Deliverable | Remaining effort estimate |
| --- | --- | --- |
| A1. Operator session and transport foundation | A usable terminal session connected to the Python bridge, with demonstrated readiness and cleanup | Complete; see docs/a1-results.md |
| A2. First real handoff and build | One evidenced Specifier → Builder → install/build run per runtime | Claude complete (see docs/a2-results.md); Codex handoff pending a usage-limit retry |
| B1. Bounded agent conversation | Clarification, review and revision routing with complete context and stop rules | Implemented and checked with controlled replies; see docs/b1-results.md |
| B2. Observed experiments and findings | Real experiments, manual app observations and a linked results report | 4–6 focused hours |

**A1 Definition of Done**
- `npm start` is exercised in a real TTY, showing readiness, menu, request and
  result views. Blocked prerequisites disable New app; Recheck recovers in the
  same session. A changed prerequisite preserves the submitted draft.
- Arrow/Enter navigation, inline empty-input errors, Escape before submission,
  busy input suppression and NO_COLOR work. Startup, help, menu navigation and
  empty input make no paid calls. Help exits 0; non-TTY startup exits 2 promptly.
- Controlled process outcomes cross the actual TypeScript/Python bridge for
  valid output, invalid output, nonzero exit, missing success terminator and
  bridge failure. Unknown cost stays unknown.
- Raw-mode Ctrl-C and OS SIGINT/SIGTERM are exercised through the CLI entry:
  tracked children terminate, available partial artifacts survive and terminal mode
  is restored. Raw-mode Ctrl-C cancels active work back to the result and backs out
  layer by layer, exiting 130 only from the top menu (a second press during a stuck
  cancel force-exits 130); OS SIGINT/SIGTERM terminate at 130/143. Normal Exit
  returns 0. No cleanup success is reported while a tracked process remains alive.
- README documents Node/Python/dependency setup, runtime selection, existing
  login, primary entry point and local-execution limitations. Copied/adapted
  files have source provenance.
- Evidence: passing type/process/bridge/UI checks plus terminal-session and
  signal-check observations. Component tests alone do not satisfy the TTY checks.

**A2 Definition of Done**
- Verify each installed runtime's account-preserving customization controls,
  structured output and role permissions. The Specifier is instructed not to
  use tools; forbidden tool/delegation events invalidate the reply. The Builder
  can edit its app and execute supported commands without permission bypasses.
  Document that post-call detection does not prevent execution.
- Retain reported token/cost data and unknown amounts. Demonstrate that unknown
  subscription cost permits the bounded handoff while call/time limits remain
  enforced; do not claim a hard dollar ceiling or fabricate a price.
- For each runtime, submit NL input through `npm start` → New app. Real fresh
  calls produce a validated criterion-ID contract and a Builder-generated app
  from an empty workspace. Save exact delivered contexts, replies, raw events,
  versions, costs/unknown amounts and message relationships.
- Observe `npm ci --ignore-scripts --no-audit --no-fund` and `npm run build`
  in a separate snapshot/check directory. Verify linked/special-entry rejection,
  workspace separation, bounded logs and honest passing/failing outcomes.
- Show the recorded outcome and artifact paths in the same operator session.
  A failing app build can satisfy this phase if the handoff, check and diagnosis
  work; agent review is not yet claimed.
- Reconcile the temporary `handoff_recorded` implementation marker with the
  planned final-status vocabulary. Until review exists, identify this as an
  intermediate milestone result rather than a final slice acceptance.
- Evidence: a saved run directory and terminal observation per runtime, linked
  to its contract, Builder output, check result, transcript and report. Then
  report milestone A's checks and stop before implementing milestone B.

**B1 Definition of Done**
- Controller routes a criterion-linked question to the Specifier and continues
  a fresh Builder call with retained files and an append-only clarification
  addendum. Scope-changing answers stop as blocked without operator mediation.
- Controller assembles a bounded source bundle with an inclusion/omission
  inventory. Reviews mark every criterion met/unmet/uncertain and return
  accepted/revise. Corrections reach a fresh Builder with prior diagnostics.
- Cycle, clarification, per-call/check, overall-time and accounting limits are
  enforced before starting work. Unknown subscription cost is recorded without
  blocking the bounded run. Invalid replies, exhausted bounds, blockers and
  interruptions stop honestly without retries or invented acceptance.
- Final statuses are exactly agent_reviewed, limit_reached, blocked, error or
  interrupted. Only an accepted review with all criteria met and a passing
  build may yield agent_reviewed. Source review does not verify browser behavior.
- Reports distinguish reviewed source, latest workspace, observed check results
  and self-reported claims. Protected artifact changes are detected.
- Evidence: focused controller checks for question/answer/continuation,
  revise/fix/review, acceptance, malformed output, each limit, blockers and
  interruption; verify delivered contexts match the saved handoffs. Both
  runtime formats remain covered at the CLI boundary.

**B2 Definition of Done**
- Run the habit-tracker experiment through the actual operator CLI separately
  for Claude and Codex, with fresh workspaces, complete artifacts and an honest
  final status/stop reason. A successful generated app is not required.
- Demonstrate result → New app without relaunching or retaining prior app
  context. Recheck cleanup and terminal behavior with actual runtime processes.
- If a real question or revision does not occur, label it unobserved with real
  agents and link its controlled check; do not manufacture improvement claims.
- For built apps, inspect saved dist/ through the loopback-only preview helper,
  stop it on exit and save manual observations separately from the transcript.
- Write docs/slice-results.md answering the five learning questions with linked
  per-runtime evidence, cost/time, review quality, limitations and comparison to
  plan.md. Include the next addition justified by observed failures or gaps.
- Evidence: real run reports, manual observations, second-app session evidence
  and the results document. Deferred isolation, hidden tests and independent
  functional verification are never presented as proven capabilities.

### Implementation checkpoint: 2026-12-15

A1 is complete. Type checking and 39 automated checks pass: 18 Python
process/protocol checks, 8 actual-entry PTY checks and 13 TypeScript bridge/UI
checks. A separate real `npm start` terminal session confirmed installed Claude
account readiness, menu/input validation, Escape, Recheck and Exit 0 without
model calls. PTY checks exercise raw Ctrl-C and OS SIGINT/SIGTERM during
controlled runtime work, verify tracked descendant termination, preserved
partial artifacts and restored terminal attributes. Setup and limitations are
documented in README.md. Evidence and scope are linked in
[a1-results.md](a1-results.md).
A2's Claude path is complete with a real `npm start` handoff and observed build;
the Codex path has an observed Specifier contract and real Builder edits, with an
uninterrupted Builder submission + build pending a usage-limit reset (see the A2
checkpoint below). B1 and B2 have not started.

At A1 completion, work stopped before A2 and no real runtime generation calls
had been attempted. The real A2 runs described below were performed afterward;
controlled CLI responses alone are not real-agent evidence.

### A2 checkpoint: Claude complete, Codex in progress, 2026-12-15

The Claude A2 acceptance path is **complete**. An initial Claude run returned an
account session-limit error before producing a contract (retained unchanged, cost
0, no Builder call). After the Claude allowance reset, a real `npm start` → New app
run (`runs/a2-claude/…tSJIYg`) produced the Specifier contract, a Builder-generated
Vite habit tracker from an empty workspace, and a factory-observed build: `npm ci
--ignore-scripts --no-audit --no-fund` and `npm run build` both exited 0 and
emitted `dist/`. Reported cost $0.4406, 2/2 calls, status `blocked` /
`phase_outcome: handoff_recorded`. No automatic retry, model change or account
switch was made.

The Codex A2 path made its first real calls under the accepted parity policy. The
Specifier returned a validated AC-01…AC-07 contract (read-only, shell tool
disabled, no forbidden events); the Builder (`-a never`, workspace-write) ran
commands and wrote files, then Codex 0.177.4 returned an account usage limit before
`ready_for_review`, ending the run honestly as `error`. This clears the earlier
capability/accounting blockers: a real contract was produced and the Builder
profile executed edits and commands without permission bypasses. The integration
now diagnoses the observed Codex usage-limit event shape with an actionable reason.
The one outstanding A2 item is an uninterrupted Codex Builder submission plus its
observed build; a clean retry runs after the reported usage reset. See
[A2 results](a2-results.md) and the [accounting decision](a2-blockers.md).

Independent build-path checks exercise real npm commands against a controlled
static-app fixture in a separate check directory. They verify linked/special
source rejection, snapshot separation, skipped dependency lifecycle scripts,
bounded logs and timeouts. These are factory integration checks, not evidence
of an agent-generated app.

### B1 checkpoint: bounded conversation implemented, 2026-12-16

B1 is implemented and checked. The controller now runs the full bounded
conversation — clarification routing with an append-only addendum, Specifier
review over a bounded source bundle with per-criterion met/unmet/uncertain
verdicts, revision cycles, and the final-status vocabulary
`agent_reviewed`/`limit_reached`/`blocked`/`error`/`interrupted`. The A2-era
`phase_outcome` marker is removed; `agent_reviewed` is produced only for an
accepted review with every criterion met and a passing factory-observed build.
Cycle, clarification, per-call, overall-time and accounting limits are enforced
before each call and build; unknown subscription cost is preserved without
blocking the run.

Evidence is focused controller checks with injected replies plus the real
TypeScript↔Python PTY boundary driving a fixture CLI through the full
contract → builder → review conversation. 70 automated checks pass (34 Python,
36 TypeScript) with type checking. Per B1's definition these controlled checks
satisfy the milestone; real dual-runtime observation of the conversation is B2.
See [B1 results](b1-results.md). The Codex real-handoff retry from A2
remains outstanding and is not required for B1.

### A. Get the first handoff working
Probe both installed CLIs, existing local logins, structured output, role
permissions and reported cost. Copy/adapt the focused Python transport and
fixtures, and establish the JSON/JSONL bridge and cancellation boundary. Implement
the npm start entry, Ink readiness/menu/NL input views, YAML loading, preflight,
the real agent CLI wrapper, run artifacts, the Specifier contract, one Builder
submission and the basic build check. Print stages and save exact handoff messages. No generic
agent framework or test-runner platform.

Done when npm start opens readiness, New app accepts an NL line, and submission
yields a spec, a Builder-generated workspace and a recorded build outcome in the
same terminal. Check blocked readiness/Recheck, inline empty-input errors, Escape
and help without paid calls; non-TTY startup must not hang. The app may fail; the
operator flow, handoff and diagnosis must work.
Exercise the first handoff/build path with each runtime in separate fresh runs,
or record its specific blocker and leave that runtime's acceptance incomplete.
A Claude-only success does not establish Codex support. Unknown subscription cost
is permitted under the accepted parity policy; call/time limits and honest
reporting remain mandatory.

### B. Close the conversation and observe it
Add question routing, the Specifier's review, revision cycles, limits, transcript
and report, with live handoff messages and a result view in the Ink session. Add focused controller checks with injected replies for a question/
answer/continuation, revise/fix/review, invalid output, limits and interruption.
These are small protocol checks, not a fake-agent framework. Verify local process
timeout cleanup, snapshot/check directory separation, and that provided contexts
match the log. Do not claim credential isolation for local builds.
Exercise the CLI boundary with controlled process outcomes for invalid runtime
output, result states and cancellation for both runtime formats. Include bridge
crashes, malformed bridge events, missing cost and runtime descendant cleanup
through the Python/TypeScript boundary. Verify both raw-mode Ctrl-C and process
signals terminate tracked groups, preserve partial artifacts and restore terminal
mode. Check NO_COLOR, busy input behavior and result -> New app with fresh context.

Run a real habit-tracker experiment per runtime, each from
npm start -> New app -> NL input with a fresh workspace. Record runtime-specific
blockers and unobserved paths honestly; do not claim both runtimes passed from
one successful experiment.
A correct terminal outcome and an honest transcript satisfy the orchestration
milestone even if the app remains flawed.
If no real question or revision occurs, record those paths as tested with
controlled replies but unobserved with real agents; do not manufacture claims
of improvement. Inspect the saved app manually when it builds.

Done when the real CLI run and focused checks show that the controller routes
the conversation, retains context, stops within limits, records what happened
and keeps the operator in the same usable session through the result. Verify
starting a second app without relaunching. Document npm start as the primary
entry; direct internal function calls alone do not satisfy the milestone.

## Compare and decide what comes next
Write docs/slice-results.md with the five opening questions, linked message and
run evidence, cost/time, review quality and manual app observations, identifying
Claude and Codex evidence and blockers separately. Map results
to the comparison areas in plan.md using implemented/deferred/blocked. Mark test
correctness, hidden-test isolation and independent functional verification as
deferred, not as capabilities proven by agent review. Also mark Docker isolation,
credential separation and hard resource caps as deferred; a successful local
run does not validate those full-plan requirements.

Defer Docker/container auth, mixed-runtime roles within a run, target registries, generated test
validation, hidden tests, offline evaluation, acceptance thresholds,
ranking/stagnation, pricing catalogs,
live dashboards, extra CLI commands, short IDs, crash recovery and component
catalogs. Choose the next addition from observed coordination failures or missing
evidence, rather than implementing the full reference plan by default.

### Accepted resume-tool parity policy

The operator accepted preserving unknown subscription dollar cost, bounding work
by calls/time, using role-appropriate runtime permissions and rejecting forbidden
tool/delegation activity from returned events. This decision applies to both
runtimes and supersedes the stricter requirements described in the earlier A2
blocked checkpoint. The historical failed run and evidence are retained unchanged.
Post-call detection is not prevention, and unknown total cost is not a $5 ceiling.
