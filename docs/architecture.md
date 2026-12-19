# Architecture

Machina builds static web apps and makes bounded changes to existing projects.
Two AI roles do the thinking and writing; ordinary TypeScript decides what happens
next. Generated apps, external projects, and Machina repairs use different checks.

```text
 Terminal UI            src/cli/
     │  request, approval, cancel
     ▼
 Controller             src/factory/controller.ts     the loop, limits and routing
     ├── prompts        prompts/*.md                  what each agent is told
     ├── messages       src/factory/messages.ts       what each agent may reply
     ├── checks         src/factory/check.ts          install, build, typecheck, tests
     ├── evidence       bundle.ts, review-source.ts, browser.ts
     ├── run state      saved-run.ts, recovery.ts, run-log.ts
     ├── repair         self-heal.ts, mirror.ts, repair.ts
     ├── observation    self-observer.ts, self-store.ts, self.ts
     └── bridge         src/runtime/bridge.ts
             │  one JSON request in, JSON lines out
             ▼
         Transport      python/machina_runtime/       one CLI call, then exit
             │
             ▼
         claude or codex CLI
```

## Reading map

- [Principles](#principles), [roles](#roles), and [the loop](#the-loop)
- [Final statuses](#final-statuses) and workflow-specific acceptance rules
- [Browser verification internals](browser-verification.md)
- [Replay](#offline-replay), [prompts](#prompts), and [messages](#messages)
- [Run folder](#run-folder), [diagnosis/storage](#logs-diagnoses-and-storage), and [introspection](#machina-introspection)
- [Trust boundaries](#trust-boundaries) and [extension walkthrough](extensions.md)

## Subsystem ownership

| Subsystem | Owns | Boundary to preserve |
| --- | --- | --- |
| Controller | Call order, approvals, limits, revision and stopping decisions | Agents return a single reply and never drive the loop. |
| Evidence | Source selection, factory checks, browser observations, review coverage | Agent claims never become observed results. |
| Runtime bridge and Python transport | One validated request, CLI execution, events, accounting, process cleanup | Provider mechanics stay below orchestration; permission controls are preserved. |
| Run storage and recovery | Saved artifacts, index, retention, continuation inputs | Old evidence remains historical; recovery refreshes checks. |
| Repair | Mirror work, original-failure replay, proof, backup, application and undo | Reviewed work is not automatically proven or applied. |
| Introspection | Advisory observation, bounded evidence, explicit paid assessment | Observation failures cannot change delivery or authorize paid work. |
| Terminal | Navigation, operator input, progress and result presentation | UI calls services and renders evidence; it does not redefine acceptance. |

These are responsibility boundaries in the current code, not isolated packages.
Shared report types still live in `controller.ts`, and some modules have mutual
imports. New work should avoid adding dependency cycles; keep state readers and
pure policies independent of workflows that execute agents. The entry point and
injected service/dependency objects connect the pieces.

## Principles

- **Code controls the loop.** An agent returns one reply; it never starts another
  agent or chooses the next step.
- **Replies are validated** before they affect anything.
- **Observed beats claimed.** A failing factory check overrides a positive review.
- **Stopping is explicit.** Every run ends with a status and a reason.
- **Every call is fresh.** Context comes from saved files, not agent memory.
- **One working agreement.** Every prompt starts with `prompts/working-agreement.md`:
  finish the work, fix causes, stay in scope, be truthful.

### The working agreement

`loadPrompts` in `prompts.ts` adds it to new apps, improvements, external projects,
chats, reviews, repairs of Machina, postmortems and introspection. `agreementSteps`
picks the lines for each step, and a template missing from it does not compile.

It is an instruction, so the review is what enforces it: unfinished work, a
symptom-only fix or a change nobody approved makes a criterion unmet, which returns
the work to the Builder. For external projects the list of changed files comes from
the Builder, so a change it leaves out can be missed. The run report records the hash
of the agreement used. A self-heal repair that changes it needs separate approval.
Prompts with a size limit allow it up to 4,000 characters of their own.

## Roles

| Role | Job | Access |
| --- | --- | --- |
| Specifier | Writes the contract, answers questions, reviews the result | Supplied text and bounded screenshot attachments |
| Builder | Writes the app | Edits files and runs commands in the run's `workspace/`, or the selected external project directory |

Both roles use the same runtime during a run. The Specifier's lack of tools is
enforced through runtime flags where available, and by rejecting replies that
used tools. For Codex, that second check detects a violation; it cannot prevent one.

### What each call receives

When a run improves an existing app or external project, the starting context
(`base-context.txt`) is a bounded file inventory plus sections of source, chosen
before any edit. Each call gets as much of it as it can use:

| Call | Starting context |
| --- | --- |
| Contract, clarification | All of it. The Specifier has no file tools and no way to ask for more at these stages. |
| Builder | The inventory and the sections for the change plan's paths (`contextFor`). The Builder reads any other file itself. |
| Reviews and their follow-ups | The inventory and the pre-edit sections of the changed and planned files. Current source comes separately in the review bundle. |
| Browser plan, readiness diagnosis | Focused current source for the planned/changed files; diagnosis receives only affected browser states. |

The starting context for the contract and the chat is ranked by relevance
(`relevanceScores` in `bundle.ts`). Each request word found in a file's path or
content adds its squared inverse document frequency, ln(1 + files / files
containing it)², doubled for a path match, so a rare word such as a component name
outweighs common ones. Notes (`.md`, `.txt`) count a quarter. Files imported by, or
importing, one of the ten best-scored files get half its score. The order is
`package.json` and entry points, then scored files, then the entry routes' import
walk; files with none of these are left out but stay in the inventory. The
100,000-character budget is still the ceiling, and per-file sizing is unchanged.
`npm run eval:context` compares this with the previous ordering on saved runs,
offline.

Context walks (`bundle.ts`) apply the project's own
`.gitignore` files at every level and `.git/info/exclude`, with the `ignore`
package. They read those files only and run no Git command. The fixed list of
folder names remains the baseline. Generated-app snapshot and check copies
(`source-state.ts`, `check.ts`) keep the fixed list only, since a build may need
ignored files.

`contextFor` (`source-context.ts`) finds sections only by the two header forms
`sourceSection` writes, and uses a complete file's stated length to skip its
content. A requested path without a section is listed as not in the initial context.

Source citation extraction handles full paths and contiguous lists of line ranges,
including `file.tsx:10-20 and 30-40`. Lists stop at prose, another path or sentence;
file-name suffixes cannot borrow another file's ranges. The same normalized spans
drive retrieval and supporting-source checks. Tests exercise the actual multi-span
review shape and verify retained code in the next prompt.

## The loop

The diagram shows the generated-app path. External projects substitute bounded
source and approved browser evidence for install/build/test checks. Repairs add
trial checks and the review rule described under [final statuses](#final-statuses).

```text
request
  ▼
contract ──────── Specifier ──▶ operator approves, or cancels
  ▼
implement ─────── Builder ────▶ question ──▶ Specifier answers ──▶ implement
  ▼ ready for review       └──▶ blocked ───▶ stop
check ─────────── factory runs install, build, typecheck, test:factory
  ▼
review ────────── Specifier: each criterion met, unmet or uncertain
  ├── all met, checks passed ─────────────────▶ agent_reviewed
  ├── checks passed, only uncertain remain ───▶ verification_needed
  ├── same source and same verdicts again ────▶ blocked
  └── anything unmet ──▶ implement, until the cycle limit
```

Each contract criterion names how it will be verified: `source`, `test`, `build` or
`browser`. The reviewer cannot raise that bar later. A review that tries gets one
correction call, without rebuilding. External web projects can use controller-operated
Chromium for approved `browser` criteria. Generated-app browser criteria remain
pending; their existing build/check flow is unchanged.

On screen, a cycle is called a round. The controller emits typed progress events
(`src/factory/progress.ts`), and the terminal draws from those alone.

An optional chat can come before the loop (`src/factory/chat.ts`). Each message is one
Specifier call that returns a reply and the whole brief. The brief then becomes the
request, so the loop needs no special handling. Its cost counts toward the run's
limit; its time does not. Until a run copies it, a chat is kept in `runs/.chats/`.

A chat can also discuss a contract that is waiting for approval. That run stays paused.
`src/factory/brief.ts` compares the brief with the contract: without a difference, the
same contract is approved and no call is made. With one, the waiting run ends and a new
one starts with the old contract in its prompt, so unchanged parts are copied.

The main menu can also open an external project by absolute path. Its bounded
source context feeds the existing contract, change plan, approval and revision
loop. `externalProject` records its canonical directory in the report. The Builder
edits that directory directly. There are no baseline, workspace, check or per-round
source copies of external projects, and no whole-project fingerprints or Git
operations. Specifier workspaces, prompts, reports and bounded source context stay
in the separate runs directory. The project and runs directory cannot contain one
another. Cancellation or failure keeps edits already made in the external project.

External projects use their own execution, policy, Builder and review templates.
Their criteria use source review or browser verification. The factory does not
install dependencies, build the application or execute test scripts. Source-only
projects require no package manifest, language or build script. For approved
browser criteria it discovers a project-associated running web server, or starts
a supported direct Next.js/Vite development command after approval. It never
selects a server just because it uses port 3000, executes dev lifecycle hooks,
or stops a server that already existed. The review reads current source, prioritizing exact planned and reported changed
files ahead of broad directories. Context selection follows a bounded relative-import
walk from detected entry points and task-relevant modules. Large important files
supply labeled line excerpts around relevant symbols, their definitions and nearby
branches; they are not silently dropped or presented as complete files. The source
text and displayed inventory share the same character budget; omission metadata is
summarized in prompts and retained in full locally. The initial bounded context
remains the available pre-edit reference. It does not claim a
complete source comparison or that unlisted files are unchanged. Reports leave
`buildPassed`, `reviewedSource` and `workspaceMatchesBuild` null and `checks` empty;
accepted external work means agent review accepted the implementation and all
approved browser criteria have current observed assertion evidence.
A reviewer that lacks source lists each piece in `needs`: lines, a name or a whole file. For new
apps and existing projects, `followUpSource` finds each one, retrieves bounded excerpts and the
controller reviews again, up to `MAX_SOURCE_RETRIEVALS` (3) times per round before using
`verification_needed`. It stops sooner when a request adds nothing new, repeats one that did not
fit, or too little time, calls or cost is left; the finished review is then kept. The next review is
told which requests were delivered, did not fit or were not found. File paths and ranges in the
reviewer's prose still work when `needs` is empty. Each follow-up re-reads
source for requested ranges and evidence cited by the previous review, including
small route files. Whole changed files do not take priority over this supporting
proof. After the initial allocation, unused follow-up space expands incomplete
requested sections beyond their initial per-file allowance. Expansion retains
every previously supplied range and other files' allocations, charges the actual
rendered size, and recomputes omissions within the same total character budget.
Requested ranges are bounded by that budget, with exact missing
spans reported rather than silently clipped at 200 lines. A follow-up that adds no
requested source or drops support for previously met criteria is not sent to the
model; the completed review and explicit gap are retained. Changed file hashes
require fresh assessment, never automatic retention of a verdict. This does not
rerun the Builder, execute the project, loosen runtime permissions or increase
cost/time limits. The call limit of a run leaves room for every request. An unresolved gap remains explicit. Generated apps and saved
Machina-app improvements retain their existing snapshots and validation commands.

Limits on cycles, questions, time and known cost come from `settings.yml` and are
checked before each call. `limits.allowance_usd` is the only dollar allowance of a
run; calls made after it, such as repair options (`self_heal.allowance_usd`), have their
own. Validators require a positive finite amount without a fixed dollar
ceiling. Remaining known allowance is forwarded through the bridge to the runtime.
Other limits retain maximums in `src/factory/settings.ts`.

A Builder call has three clocks. `call_clock.py` reads the event stream as it arrives and gives
each moment to the model or to its commands: `model_seconds` stops while a command runs,
`command_seconds` bounds one command, and `timeout_seconds` is what is left of the run. Claude's
own command limit is set to the same value, so a slow command normally fails without ending the
call; 30 seconds later the whole call is stopped. Other calls run no commands and have one clock.
Stopping a call also stops the process groups of its tools, which get a second to clean up.

The same reader sends `activity` and `account` events over the bridge. `account.ts` decides from the
last `account` event whether to ask (`ControllerDeps.confirmAccount`) before the next call. The
run's clock is paused while it waits, and a run without that callback is not stopped.

### Final statuses

| Status | Meaning |
| --- | --- |
| `agent_reviewed` | The workflow's review gate completed; see the distinct rules below |
| `verification_needed` | Available checks/review found no unmet criterion, but required evidence remains missing |
| `limit_reached` | A cycle, question, call, time or cost limit ended the run |
| `blocked` | An agent or the controller could not continue usefully |
| `error` | The runtime, a reply or the factory failed |
| `interrupted` | The operator cancelled |

For a generated app, review must accept every criterion and required factory checks
must pass. For an external project, review must accept every criterion with current
assertion evidence for all approved browser criteria; build/test fields remain null
or empty. For a Machina repair, passing trial checks plus no blocking review objections
can complete review while nonblocking findings remain in `notes`. This is a candidate
repair, not proof that it is safe to apply: proof and operator-approved application
are separate steps. `blockingObjections` in `review-outcome.ts` defines that exception.

An operator can confirm the unproven criteria of a `verification_needed` run. The status stays;
`confirmed.yml` records the confirmations with hashes of the reviewed files, and `humanVerified`
in `src/factory/review-outcome.ts` decides whether the run then counts as complete.

`agent_reviewed` is not independent proof. The Builder writes the tests that
`test:factory` runs, and an agent reviews the source.

## Browser inspection and autonomous verification

For approved external-project browser criteria, the controller discovers a
project-associated server, gathers references, and plans acceptance after implementation.
`browser.ts` executes bounded operations; `browser-readiness.ts` constrains diagnosis
to prerequisites. Current observed failures override agent claims. Existing servers
are never stopped, and owned resources are closed at the end of the run.

See [browser verification internals](browser-verification.md) for process ownership,
planning, captures, follow-ups, screenshots, and application-error handling. The
[operator guide](usage.md#external-web-inspection-and-verification) describes setup
and what results mean.

## Offline replay

`src/factory/replay.ts` reruns the current controller against a saved external-project
run without calling a model. The boundary is the `agent` dependency, which `call()`
uses for every model call: replay passes a function that compares call *k* with
recorded call *k* in `messages.jsonl` on role and exact prompt text, and returns the
recorded reply when they match. The first difference stops the replay. Its cause
comes from the file hashes (`sha256`) that each `bundle-N.yml` entry now records:
review files that changed since recording are named; otherwise Machina's input
changed. Each message line records its `round`, so a review's bundle can be found.

The starting context comes from the recording's `base-context.txt`
(`ControllerDeps.initialContext`), and a replaced contract from
`previous-contract.txt`, because the external project has been edited since. A
resumed recording is replayed through `resumeApp` on the same parent.

Browser work is recorded per capture: every `observeBrowser` attempt writes
`browser-capture-K.yml` with its round, stage, plan, server identity, and raw
records or error, before `mergeBrowserEvidence` combines them. A replay serves
capture K only for an identical round, stage, plan and optional selected-page indexes, and copies its
screenshots so the prompts' screenshot lists match.

Replay refuses generated-app runs, runs whose project is gone, and runs without
`messages.jsonl`. Its runs go to `<repo>/replays` (`ControllerDeps.runsDirectory`),
carry `replay: {from, live_from?}` in the report, and are never listed with
saved or recoverable runs. Continuing live (after confirmation) sends Specifier calls
to the real runtime and the real browser; it stops before any Builder call.

## Prompts

| Template | Used for |
| --- | --- |
| `policy.md` | Rules for criteria and evidence, included in the contract prompt |
| `execution-contract.md` | What a generated app must provide |
| `external-execution-contract.md` | Edit an external project in place without managing its execution |
| `external-policy.md` | Source criteria by default; browser only when requested or not settled by source |
| `browser-plan.md` | Bounded controller-operated inspection and verification plan |
| `browser-readiness.md` | Readiness-only diagnosis; cannot rewrite product acceptance checks |
| `external-builder.md` | Focused implementation inside the external project |
| `external-specifier-review.md` | Review bounded source and observed browser evidence without claiming a complete diff |
| `existing-app.md` | Source context when improving an app |
| `specifier-chat.md` | Talking an idea through and keeping the brief |
| `specifier-contract.md` | Request to contract |
| `specifier-clarify.md` | Answering a Builder question |
| `specifier-review.md` | Reviewing source and check results |
| `specifier-review-correction.md` | Correcting a review that raised the bar |
| `postmortem.md` | Explaining an undelivered run, when the operator approves it |
| `self-heal.md` | Proposing repairs to Machina itself, when the operator approves it |
| `self-introspect.md` | Bounded assessment of Machina with a frozen evidence packet and validated opaque citations |
| `self-heal-review.md` | Added to the review of a repair: what the free checks showed, the latest edits, and when another round is worth paying for |
| `builder.md` | Implementing and revising |

Syntax:

- `{{name}}` inserts an input.
- `{{#name}}…{{/name}}` is kept only when that input is not empty.
- `{{^name}}…{{/name}}` is kept only when it is empty.

Inserted text is never read as template syntax. `src/factory/prompts.ts` lists the
inputs each template may use. A missing file, unknown input or malformed tag
blocks readiness, before any paid call. Leaving out an available input is
allowed, so check that a shortened prompt still carries what the agent needs.

## Messages

`src/factory/messages.ts` defines each reply once. The same definition validates
the reply and generates the JSON Schema given to the runtime.

| Message | From | Contains |
| --- | --- | --- |
| `ChatReply` | Specifier | A chat reply and the whole updated brief |
| `Spec` | Specifier | Overview, criteria, assumptions; also a change plan when improving an app |
| `Submission` | Builder | `ready_for_review`, `question` or `blocked`, plus its own account of the work |
| `Clarification` | Specifier | An answer within the existing scope, or `blocked` |
| `Review` | Specifier | A verdict and evidence for every criterion, plus issues |
| `PostmortemReply` | Specifier | Causal chain, prevention and open questions, each claim citing a record |
| `SelfAssessmentReply` | Specifier | At most three cited findings, no change, or more evidence needed; optional draft experiment |
| `SelfHealReply` | Specifier | One to three causes in Machina, each with a change and its cheapest proof. `SelfHealEvidenceReply` allows only better evidence, when the cause is unknown |

## Run folder

Each run gets its own folder in `runs/`:

| Path | Contents |
| --- | --- |
| `request.yml`, `settings.yml`, `execution-contract.txt` | Inputs |
| `spec.yml`, `change-plan.yml`, `addendum.md` | Contract, plan and clarifications |
| `message-N-prompt.txt` | Exact text for call N |
| `call-N/` | What the transport received and returned, including raw CLI output |
| `messages.jsonl`, `transcript.md` | All handoffs, for machines and for people |
| `workspace/` | The generated app as the Builder left it; external runs use the original project directory instead |
| `source-N/`, `check-N/`, `check-N.yml` | Checked snapshot, its build, and the results for cycle N |
| `review-N.yml` | Review of cycle N after factory checks are applied |
| `chat/` | The conversation and brief, when the run started with a chat |
| `report.yml` | Outcome, reason, limits, cost and prompt hashes |
| `browser-capture-K.yml` | Each browser capture's plan, server, and raw records or error. `report.yml` refers to these instead of copying them; `loadSavedRun` merges them back |
| `events.jsonl` | What happened, as it happened: steps, calls, checks, decisions and original errors |
| `failure.yml` | Diagnosis of an undelivered or rejected run |
| `postmortem.yml`, `postmortem-call-N/` | The approved explanation, and its call |
| `self-heal.yml`, `self-heal-call-N/` | The proposed repairs, and their call |
| `self-heal-decision.yml`, `self-heal-request.md` | What the operator chose, and the request written from it |
| `trial-N.yml` | In a repair's own run: what the free checks after round N showed |
| `source-requests-N.yml` | What the reviewer asked for in a round, the result of each request, and why it stopped |
| `bundle-N-context-K.yml` | What request K of round N supplied; `bundle-N-context.yml` is the latest |
| `self-heal-source/` | The project files a failed review cited or asked for, so that the failure can be repeated |
| `self-heal-repair.yml`, `self-heal.diff`, `self-heal-backup/` | The repair's proof and state, its exact change, and the files it replaced |
| `self-heal-work/` | Numbered copies of the files a repair changed, made while its Builder worked |
| `previous-contract.txt` | The contract this run replaced, when there was one |

Demo runs have no `call-N/`. Improvement runs also have `base-source/`, `base-context.txt`, `base-app.yml` and
`source-diff-N.yml`. The controller fingerprints contract, prompt and transcript
files around every agent call, and stops with an error if one changes.

`message-N-prompt.txt` is the only copy of a prompt: the controller deletes the
transport's identical `call-N/prompt.txt`. Older files may be compressed as
`<name>.gz`. Read run files with `readRunFile`, which accepts both forms.

## Logs, diagnoses and storage

| Module | Does |
| --- | --- |
| `run-log.ts` | Appends to `events.jsonl`, redacts credentials, finds runs that died |
| `run-index.ts` | `runs/index.jsonl`: one line per run that outlives its folder, plus feedback, pins and proven fixes |
| `diagnosis.ts` | Turns saved facts into one cause and writes `failure.yml` |
| `postmortem.ts` | The one optional, paid explanation |
| `self-heal.ts` | Proposes repairs to Machina: checks for an existing fix, selects source, verifies citations, saves the choice. It changes no code |
| `self-heal-evidence.ts` | Reads saved bundle coverage and the initial review into bounded, cited diagnostic facts. Compares source hashes before computing missing-content size; includes any saved postmortem as a previous model assessment. No model calls or writes |
| `mirror.ts` | Keeps `Mirror/`, the copy of Machina where repairs happen, and detects changes to the original |
| `original-failure.ts` | Saves what a failing step used, and repeats that step with any copy of Machina |
| `review-source.ts` | Fetches the source a review lacked. Shared by the controller and `original-failure.ts` |
| `../demo/repair.ts` | Prepares the demo's stand-in for Machina, in the system's temporary folder |
| `saved-work.ts` | Copies the Builder's changed files after each command, and undoes a command that was cut off |
| `repair.ts` | Runs the chosen repair in Mirror, continues one that stopped early (`loadContinuation`), proves it, applies it with a backup, and undoes it. Only a proven repair marks its failure as repaired. `restrictedPath` files need a separate approval; `blockedPath` files are never applied |
| `run-records.ts` | What the terminal can show and do for a finished run |
| `storage.ts` | Cleanup, compression and removal of old runs |

- **Logging never changes a run.** A write error is shown once, then logging stops.
- **The diagnosis is code, not a model.** What stopped the run is judged first; what it
  left unfinished is listed under `contributing`. Causes are `machina_bug`, `environment`,
  `app_defect`, `missing_context`, `agent_runtime`, `limit` and `unknown`.
- **An agent's statement alone never sets a cause.** `source-requests-N.yml` records what Machina
  did with each request, and that decides between five kinds: requests used up, did not fit, not
  found, asked again and not named. Runs from before that file use the bundle's metadata and one
  mixed kind, `source_not_supplied`, for which a recorded fix settles nothing.
- **A fingerprint** hashes the stage, kind and error line without paths, IDs and numbers,
  so the same failure is recognized in another run.
- **Original errors** go to the log and the diagnosis, never into a prompt: the `error`
  of a browser observation, and the `detail` of a server or bridge error.
- **Nothing is written into** replays or runs older than the log. Demo failures are diagnosed
  but listed only in the demo, never counted as seen before, and never sent to a model.
- Errors that need a new rule belong in `kinds` or `messages` in `diagnosis.ts`.

Storage removes whole runs only when the total is over the limit, in this order:
abandoned chats, demos, replays and cancelled runs; successful runs; repeats of a known
failure (the first and latest two stay); other failures; resumable runs. Running, open and
pinned runs, the current version of every saved app, and the runs those were built from
are never removed. Links are never followed.

## Machina introspection

`self-observer.ts` receives bounded call facts only after terminal replies pass
controller integrity checks. Transport throws remain attempts with unknown cost.
Counters and signal checks run in memory; a coalescing writer keeps at most one
pending summary per run. Finalization captures report and diagnosis facts before
storage cleanup. Observation failures emit one advisory and cannot alter agent
prompts, call order, approvals, application accounting or delivery. Scripted agents
opt in with an injected temporary `selfStore`; production defaults to collection.
Demo, replay (including live continuation), repair and introspection work are excluded.
Saved operator feedback updates only already-collected summaries, without backfill.

`self-signals.ts` defines four versioned advisory rules: three completed review
retrieval calls, two completed readiness diagnoses, the same failure fingerprint
in three distinct eligible attempts, or one saved rejection of an accepted result.
These are reasons to investigate, not confirmed causes or statistical performance
claims. Unknown code identity disables comparisons. Waiting/check time, call purpose,
actual terminal status, runtime/model, prompt/settings identity and known/unknown
cost remain separate. Recovery-chain relationships and missing references are explicit.

`self-store.ts` keeps versioned `recent.json` and `suggestions.json` under
`.machina/self/`, with `MACHINA_SELF_DIR` as an override. Each has at most 100 entries
and 256 KiB; summaries have at most eight references and 2 KiB. The recent window is
30 days, with no historical index scan. Atomic private writes and process-owned
locks protect updates. Dismissal, deferral and assessed evidence survive restart;
new code identity alone cannot renew a suppressed issue. Capacity preserves live
suppression records and reports incomplete coverage.

`self.ts` runs explicitly requested introspection with the existing tool-free
Specifier transport and a separate allowance (default $0.50). Its maximums are
180 seconds and two calls; the second only corrects schema/citations using the
same frozen packet. Unknown or exhausted provider cost cannot authorize correction, so Codex gets one call.
`self-evidence.ts` selects at most 20 recent summaries and three historical detailed
examples, with an explicit trigger outside that count. Previous introspections are
dated agent assessments, not production observations, and references are never
recursively expanded. Repairs recorded in the run index become `repair-record` evidence next
to the run they concern: repaired since, or returned after an earlier repair. Open failures
take the detailed places first. Historical reads/content/time and cumulative prompt characters
have shared persisted budgets. State-cache reads also consume evidence budgets.
Plain/gzip reads stream within decoded-byte limits, deadlines and cancellation.
Current source comes from a maintained rule-to-source map, with bounded numbered
excerpts, prefix hashes and file identities; rechecking included files gates current
state conclusions. Invented IDs or unsupplied source lines are rejected.

Sessions retain a manifest, packet, exact prompts, raw results, runtime artifacts,
usage and validation errors. Interrupted sessions retain accounting and never
restart automatically. At most 20 terminal sessions and 50 MiB are retained, with
pending experiments protected. Each new session receives a 2 MiB allocation;
Python's optional artifact limit caps output sinks while the process runs and
reserves failure/accounting space. Capped Codex calls obtain their answer from the
validated final stream message, avoiding an unbounded CLI-written answer file.
Tool, sandbox and permission flags are unchanged. Process cleanup remains owned
and may finish after the session deadline, recorded separately.

The main-menu **Machina** entry opens free suggestion/history views and a scope
screen. **Run introspection (paid)** is the only start action. The operator session
serializes it with application work and handles cancellation. Results have Summary,
Evidence and Time and cost pages; saved results reopen without calls. Advisory
progress events preserve round timers and focus. Findings may draft experiments
or refer eligible failures to existing Machina repair options; general Mirror
optimization execution and Self 2.0 remain future work.

## Trust boundaries

**Generated code runs with your user privileges.** There is no container. The
Builder's commands and the app's build can reach your files, credentials and
network. Separate folders and file hashes catch mistakes, not attacks.

- Dependency lifecycle scripts are disabled, but the app's own build script runs.
- Model credential variables are not passed to builds. Stored logins remain
  readable by anything running as you.
- Codex reports no dollar cost, so the cost limit cannot bound it. Call and time
  limits still apply.

## Extending it

| To change | Edit |
| --- | --- |
| What an agent is told | `prompts/*.md` |
| What every agent must respect | `prompts/working-agreement.md`, and `agreementSteps` in `prompts.ts` |
| The inputs a prompt can use | `promptInputs` in `prompts.ts`, and its `render` call in `controller.ts` |
| What an agent returns | `messages.ts`, then the code in `controller.ts` that uses it |
| Factory checks | `check.ts`, and `factoryCheckSchema` in `evidence.ts` |
| Live progress on screen | `progress.ts`, then `src/cli/ui/progress.tsx` |
| CLI flags or event parsing | `python/machina_runtime/runtime.py` |
| The loop itself | `createApp` in `controller.ts` |

`createApp` accepts replacement `agent`, `check` and `prompts` dependencies, so the
whole loop can run without a model. `src/demo/agent.ts` is a complete example, and
`tests/controller.test.ts` covers the other paths.

Start with the [custom-check walkthrough](extensions.md), which uses the real
controller and scripted agents. Dependencies are internal TypeScript extension
points, not a versioned plugin API. Supporting another generated-app target still
requires coordinated prompt, check, and preview changes; propose that scope before
implementation.
