# Using Machina

The full operator guide. For a quick start, see the [README](../README.md).

## Contents

- [Setup](#setup) and [configuration reference](#configuration-reference)
- [Free demo](#demo)
- [Operator session](#operator-session): new apps, external projects, results, and previews
- [When a run does not deliver](#when-a-run-does-not-deliver) and [repairing Machina](#repairing-machina)
- [Storage](#storage) and [offline replay](#offline-replay)
- [Run behavior and artifacts](#current-run-behavior-and-artifacts)
- [Local execution limitations](#local-execution-limitations)
- [External browser verification](#external-web-inspection-and-verification)
- [Machina introspection](#machina-introspection)
- [Troubleshooting](#troubleshooting)

## Setup

Install Git, Node **>=24.24.0 <25** with npm, and Python **>=3.10** with venv
support. Use a macOS or Linux terminal; process cleanup and server discovery use
POSIX tools. Clone the source before following the rest of this guide:

```sh
git clone https://github.com/manuelro/machina.git
cd machina
```

If you already use nvm, select the checked-in Node version:

```sh
nvm install
nvm use
```

Otherwise activate a supported Node installation. Then install dependencies:

```sh
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

The checked-in `.nvmrc` selects Node 24.24.0. Machina does not install Node,
Python, agent CLIs or account credentials. Activate your normal Node environment
before running npm commands. The Python bridge defaults to `.venv/bin/python`;
`MACHINA_PYTHON` can select an existing compatible Python executable instead.

Set `runtime: claude` or `runtime: codex` in `settings.yml`. Both roles use the
same runtime and its configured default model for the whole run. The operator can
also switch the runtime in-session under **Setup and tools** ("Switch to …"); this is
a session-only selection that re-probes readiness and never rewrites settings.yml
or switches silently. Limits must be positive. The dollar allowance is set only by
`limits.allowance_usd` in `settings.yml`, with no additional fixed dollar ceiling;
other limits retain the maximums in `src/factory/settings.ts`. Each runtime call
receives the remaining configured allowance after known reported spending.

Time has three limits. `limits.agent_seconds` is the model's own time in one call: while the
Builder waits for a command, such as a test suite, that clock stops. One command may take
`limits.command_seconds` (300 unless you set it, at most 600). `limits.run_seconds` covers the
whole run, commands included.

Claude reports how much of your session and weekly limits is used, and Machina shows the fuller
one next to the cost. Before a call that would start at 85% or more, the run waits and asks you
first, at most once. `limits.session_ask_percent` changes that share. Codex does not report it.

The factory UI dependencies do not constrain the Builder's app framework.

Install the chosen CLI using its normal setup and sign in locally with
`claude auth login` or `codex login`. Machina checks existing account login and
does not launch a login flow, copy credentials, change the configuration home,
select API-key authentication, or silently fall back to a different runtime.

Runtime readiness validates the installed CLI's local role/tool controls and
existing account login. Codex does not supply a
dollar cost for these runs; call counts, time budgets and known-cost accounting
remain active. The result details retain the accounting provenance.

## Configuration reference

Edit `settings.yml` from the repository root. It selects `claude` by default and
sets the checked-in application allowance to $10. The table distinguishes required
fields from defaults used when optional fields are absent.

| Setting | Meaning and bounds |
| --- | --- |
| `runtime` | Required: `claude` or `codex`; both roles use the selected runtime. |
| `limits.cycles`, `limits.questions` | Required positive integers; at most 3 rounds and 2 clarification questions. |
| `limits.agent_seconds` | Required positive model time per call; at most 600 seconds. |
| `limits.run_seconds` | Required positive working time per run; at most 2700 seconds. Operator approval waits are excluded. |
| `limits.check_seconds` | Required positive time for a check phase; at most 300 seconds. |
| `limits.allowance_usd` | Required positive finite application allowance; applies to known reported cost. |
| `limits.minimum_call_usd` | Required positive remaining allowance needed before a call; at least $0.25. |
| `limits.command_seconds` | Optional per-command limit; 300 seconds by default, at most 600. |
| `limits.chat_messages` | Optional positive integer; 10 by default, at most 20. |
| `limits.session_ask_percent` | Optional Claude account threshold; 85 by default, at most 100. |
| `storage.*` | Optional retention and free-space settings; see [Storage](#storage). |
| `self_heal.allowance_usd` | Optional separate allowance for a repair proposal; defaults to $1. |
| `self.*` | Optional collection and paid introspection settings; see [Machina introspection](#machina-introspection). |

`src/factory/settings.ts` validates the supported keys and bounds. Unknown keys are
rejected. Increasing a dollar allowance cannot make Codex report its unknown cost.

| Environment variable | Purpose |
| --- | --- |
| `FACTORY_RUNS_DIR` | Run artifacts; defaults to `./runs`. Keep separate from an external project. |
| `MACHINA_PYTHON` | Compatible Python executable; defaults to the repository's `.venv/bin/python`. |
| `MACHINA_PREVIEWS_DIR` | Preview registry; defaults to `~/.machina/previews`. |
| `MACHINA_SELF_DIR` | Private observation/introspection store; defaults to `.machina/self/`. |
| `NO_COLOR` | Disable application color. |

## Demo

`npm run demo` runs one fixed request with scripted agents. The controller,
install, build, tests, limits and screens are the real ones. It needs no
`settings.yml`, Python, agent CLI or login.

Both agents claim the first version is finished. One of the app's own tests fails
when the factory runs it, so the work goes back to the Builder and passes on the
second round. Choose **Improve this app: add deleting** on the result to see how a
change to an existing app is reviewed and built. Choose **Run the demo, starting with
a chat** for a scripted conversation; press Enter to send each prepared message. **Talk it through** on the contract
shows the same for a finished contract: the first message changes nothing, the second does. Choose **Run the demo, ending in a
failure** to see what Machina shows when it cannot deliver: the Builder repairs the wrong
thing twice, a real test keeps failing, and the result offers the diagnosis, the run log and
a scripted postmortem. Choose **Run the demo, ending in a Machina problem** to see **Self
heal options**: there the app is fine, but Machina leaves a large file out of the review.
The same result has one unproven check: choose **View pending checks** to read it in full and
confirm it yourself.
Choose option 1 to follow a whole repair: replacing Mirror, the contract, the build, the proof,
applying and undoing. The agents are scripted and the tests are real, but "Machina" there is a
small stand-in project in your system's temporary folder, so your own copy is never touched.

Choose **Machina introspection** to look around Machina's own screens. They use sample runs and
scripted replies, also in a temporary folder. **Past introspections** has one example of each way
an introspection can end, and **New introspection** gives a different kind of answer each time.
Demo runs are saved in `runs/` and labeled in `report.yml`. They
have no `call-N/` folders, and are left out of **Saved apps** and time estimates.

## Operator session

```sh
npm start
```

Readiness checks settings, Node/npm, Python dependencies, the selected CLI and
existing login, and a writable runs location. These checks do not make model
requests. The main menu shows only the outcome in its corner: `✔ Ready`, or
`! Setup needs attention`. **Setup and tools** lists every check, problems first.
Choosing **New app** or **Open external project** while something is wrong opens that
screen; fix the prerequisite and choose **Recheck readiness**, and Machina continues
with what you chose. Past runs and Saved apps stay available throughout.

- Use arrow keys and Enter to choose a menu item. Going back returns the cursor to the item
  you opened.
- Text fields use the usual shell keys. Cmd shortcuts work only if your terminal translates them.

  | Action | Keys |
  |---|---|
  | Earlier or later message | ↑ / ↓ |
  | Move by word | Option+←/→, Ctrl+←/→, Alt+B / Alt+F |
  | Start or end of the line | Ctrl+A / Ctrl+E, Home / End |
  | Delete the previous or next word | Ctrl+W or Option+Backspace / Alt+D |
  | Delete to the start or end | Ctrl+U / Ctrl+K |
  | Put back what Ctrl+W, U or K deleted | Ctrl+Y |
  | Undo | Ctrl+_ |

  ↑ recalls up to 50 messages from this session, and your draft is still there when you come back
  down. They are kept in memory only. Requests and chat messages are recalled together; project
  paths and notes have their own.
- **Saved apps** lists generated applications by a readable app name, newest first.
  Improvement requests are grouped with their original app and never become
  separate entries. Contract-only attempts are excluded; opening an app selects
  its latest accepted revision or current passing build with verification
  pending. Pending builds are labeled explicitly. Without a usable revision,
  the original generated source is opened. Opening one shows what the project is, where its
  last change stands now, and any check that is still open, named. The menu starts with the
  most useful step: **Review the open check**, **Preview app** or **Make another change**.
  **About the last change** has the plan, marked as written before the work, then the result,
  criteria, cost, files and diagnosis. **More** holds pinning and Machina repair.
- **Setup and tools** holds the checks, the runtime switch, Preview servers and offline
  replay.
- **Preview servers**, under **Setup and tools**, lists running Machina previews across operator sessions and
  projects for your local user. Select a server to stop it, or choose **Stop all
  preview servers**. This stops the servers while keeping their CLI sessions open.
- **Open external project** asks for an absolute path to an existing project in any
  language. It needs no package manifest or build script. Its directory and
  Machina's runs directory must not contain one another. Opening it makes no model
  calls. Describe the fix or feature in the usual request field, discuss it with
  Tab if needed, and approve the same contract and change plan. The Builder edits
  that directory directly. Machina reads bounded source context; it does not copy
  the project, manage Git, install dependencies, build it or run test scripts.
  Source-only work uses agent source review. Rendered UI requirements can use
  browser verification, selected automatically in the contract. Machina discovers
  the project server and inspects/verifies the relevant app state itself. When the
  reviewer lacks source it can ask for exact lines, names or files, up to three times
  per round. Unresolved gaps stay pending instead of inventing a passing build.
  Run records and bounded prompt/review context stay in Machina's runs directory.
  Cancelling or stopping leaves any edits already made in the project. Continue
  with **Improve this app**, including after reopening it from **Saved apps**.
  **New app** clears the external-project context.
- **Past runs** lists every saved run, newest first: what it needs now, result, work time
  and cost. ←/→ filters by **Needs you**, **Failed**, **Stopped** or **Complete**. Open a run to see
  its last recorded state and everything that still applies. The line under the list names the keys
  that work for the selected run: `r` resume, `d` diagnosis, `h` saved Machina repair options, `p` pin.
  Attempts cancelled before any work are counted on the run they would have resumed.
- **Resume verification** is offered on a past run whose implementation was saved but not
  accepted. Without saved work, **Use this request again** puts the request back for you to edit.
  Browsing and opening the confirmation make no model calls. Approval starts a
  new linked attempt with the current runtime and a fresh bounded allowance shown
  as **New limits**; the original attempt's spending is kept in its own report.
  Machina checks the current files and reruns the relevant browser or generated
  build/test checks before considering any repairs. It does not rewrite working
  changes or analyze the contract again. Actual defects can trigger repair within
  the displayed round limits. Old observations are historical, not a current pass.
  Completed/demo runs, contract-only cancellations, missing source and malformed
  recovery artifacts are excluded. Only the latest usable attempt in a recovery
  chain is listed, and acceptance closes that chain. Original run folders remain
  intact; a new report links back through `resumedFrom`.
- **New app** opens a single-line natural-language request field.
- Empty input shows an inline error. Escape returns to the menu before submission.
- Enter on a nonempty request rechecks readiness, then runs the Specifier to produce
  the contract (one paid call). You then see what the app must do, how each item will
  be checked, and what was assumed because you didn't say. Use **←/→** for the full
  wording. Choose **Build it** to continue with that contract, **Talk it
  through** to discuss it, or press Esc to edit your text. The contract waits meanwhile:
  if nothing changes, you return to the same one at no cost. If something does, a new
  paid call updates it, with the old contract as its starting point. A changed prerequisite instead preserves the draft.
  The estimate is an approximation (agent latency and the number of
  clarifications/revisions are not knowable in advance), shown as a bounded range.
- **Talk it through** (Tab on the request screen) opens a chat before anything is
  written. Each message is one paid call, and replies arrive whole. The brief of
  what you agreed stays on top. Press **↓**, or Enter with nothing typed, to reach the
  options below the text field: **Write the contract**, which you still approve, or go
  back. After a contract, item numbers match it, so you can say "drop 4", and changes
  are marked `+` (new), `~` (changed) and `-` (removed). For an existing app, the chat sees its source and last contract.
  `chat_messages` in `settings.yml` limits the length (10 by default, at most 20), and
  the cost counts toward the run's `allowance_usd`. The conversation is saved in the
  run's `chat/` folder. Chats you abandon stay in `runs/.chats/`.
- While working, the screen shows the current round and its three steps: build,
  check and review. The active step has its own timer. A finished round shrinks to
  one line with its outcome, and that record stays in your terminal afterwards. The
  full conversation is in `transcript.md`.
- The contract screen shows what has been spent, what similar past runs cost, and
  your limits. While working, the total time and cost so far are at the top right;
  cost updates when an agent finishes. **View details → Time and cost** has each
  step's time, cost, tokens and the share of input reused from the provider's cache.
- Time spent reading the contract is recorded separately and does not use up
  `run_seconds`. Claude costs are list prices, so a subscription may not charge them.
  Codex reports tokens but no cost, which is shown as "not reported", never as $0.
- The result screen leads with **complete**, **incomplete**, **failed** or
  **cancelled**, followed by separate implementation, build and review signals.
  Green marks confirmed success, amber marks incomplete work or verification,
  and red marks failures. Text labels retain the same meaning with `NO_COLOR`.
  A passing build alone never means the whole request is accepted.
- If the workspace changed after the last checked snapshot, the result labels
  the newer edits unchecked and offers **Preview last checked build**. It does
  not present that preview as the latest source. **Continue editing** resumes
  from the latest workspace on an incomplete improvement.
- **View details** has **What happened**, **Criteria**, **Time and cost**, and **Files**
  sections, with **Plan** when opening a saved version. Criteria and plan content may
  span multiple pages. Switch with **←/→** and leave with **Esc/Ctrl+C**:
  - **What happened:** each round's checks, what failed, and why the run stopped.
  - **Criteria:** every requirement and how it was checked. Anything unmet or
    unproven comes first, with its evidence.
  - **Time and cost:** per-call time, tokens, known spending and unknown costs.
  - **Files:** where the app, the conversation and the full report are saved.

  Status codes, call counts, limitations and the Builder's own summary are in
  `report.yml`.
- A passing build offers a browser preview, which starts a loopback-only static
  server and prints its local URL. **Open app in browser** reopens it; **Stop
  preview server** stops it. Details can be browsed while the preview stays open.
  Leaving the result for the main menu or exiting stops the server. Preview
  uses saved output without rebuilding or making agent calls. **New app** is
  available on fresh-build results and starts with an empty workspace.
- Ctrl-C is a layered back/cancel: during a run it cancels the work (saving partial
  artifacts) and returns to the result; when idle it backs out a layer and exits 130
  only from the top menu. A second Ctrl-C during a stuck cancel force-exits. OS
  SIGINT/SIGTERM (e.g. `kill`) still terminate via the same cleanup path at 130/143.
  Normal Exit is 0; unsupported/noninteractive startup is 2. Cleanup failures are errors.

`npm start -- --help` prints usage without checking authentication. Redirected
stdin/stdout, `TERM=dumb` and CI are rejected instead of waiting for input.
`NO_COLOR=1 npm start` removes application color even with inherited FORCE_COLOR.
Node itself may emit an environment warning before application startup when
both variables are set.

All actions are available through the **`npm start`** menu; no extra arguments
are needed. **Saved apps** opens previous results and **Preview servers** manages
running demos. Existing-app screens offer improvement, preview and artifact
actions; **New app** is available from the main menu and fresh-build results.
Library names and hidden apps are recorded in `runs/.app-library.json`, separate
from run artifacts and history. Hiding an app preserves its files, and future
generated apps continue to appear automatically. The optional shortcut below opens the latest result directly:

```sh
npm start -- --inspect latest
# Or select a run directory or its report.yml:
npm start -- --inspect runs/<run-folder>
```

This opens the same result screen without checking settings, tools or login.
A saved project offers **Preview app** for a passing build, or **Review the open
check** when verification is pending. **Make another change** opens an improvement
request. The fresh-result screen can instead offer **Improve this app**. Improvements use
the same request → contract → Build it → Builder → build → review flow.
After you describe an improvement, the Specifier prepares a change plan before
implementation. The summary separates what must change from what must stay,
and **Worth knowing** lists risks to weigh before you approve. **Change plan** shows
the files to add, change or remove, and what won't change. The ordered steps and
planned checks go to the Builder and are saved in `change-plan.yml`. Use **←/→** to switch pages, **Build it** to start the Builder,
**Talk it through** to discuss it, or Esc to edit your request. Existing
path references are validated against the source inventory. Opening a saved app
makes no agent calls; producing a new plan uses the normal contract call. Old runs
without a plan are labeled accordingly rather than assigned an invented plan.

The plan is saved in `change-plan.yml`, the contract and the run report, and is
delivered to implementation and review. It describes intended work; a passing
build does not independently prove every planned behavior or check.

The new workspace starts with the existing source and assets, and both agents
receive existing-app context so they can reuse assets and preserve behavior.
A successful run uses its reviewed source; an unfinished run uses its latest
workspace. Each improvement gets a new run folder with `base-app.yml`, a
`base-source/` snapshot and `base-context.txt`, keeping the earlier run intact.
Dependencies, prior build output and credential files are excluded from the
copied source. **New app** always starts empty. Missing builds show an error and leave the report available. Back to
menu checks readiness before allowing a new app. `latest` selects the most
recently modified report under the runs directory, including grouped experiments.

Preview registrations are stored privately under `~/.machina/previews`;
`MACHINA_PREVIEWS_DIR` can select another registry location. Only registered
Machina previews are listed and stopped. Closed or crashed servers are removed
from the list when checked.

Set `FACTORY_RUNS_DIR` to change the default `./runs` location. No request file,
subcommand, global executable or shell-quoted prompt is needed.

## When a run does not deliver

The result shows the **Cause** and what to do **Next**. **View diagnosis and log** shows what
is missing, the reviewer's words, the evidence files and, with ←/→, the whole run log.
It also says why a postmortem is not offered. **Open run folder** shows every saved file.
Machina works this out from saved facts, without a model call. When the facts do not settle
it, the cause is shown as **Not established by the evidence**.

- **Past runs** on the main menu lists them under **Failed** or **Needs you**, including runs
  that stopped because Machina itself was killed. Those are diagnosed at the next start.
- **This isn't what I asked for** rejects a result that Machina accepted. Your explanation
  is optional.
- **Why? Press Enter to skip** appears once after you cancel a run or discard a contract.
- **Create postmortem** is offered when the free diagnosis leaves something to learn. It
  makes one model call, after you approve it, with a limit of $0.50 apart from the run's
  allowance. Codex reports no dollar cost. The agent receives the diagnosis and a short
  timeline, not your source or raw logs.
- Options that were already proposed are saved with the run: **Past runs** shows how many, and
  **Machina repair options** reopens them at no cost, from the result or from its diagnosis.
- **Machina repair options** appears when Machina itself may be at fault: an error in its code, a
  reply it could not use, source it did not supply, or a cause the facts do not settle.
  Opening it is free and first checks whether the current code already fixes the failure.
  It shows what happened in a few lines. **See what was missing** lists the exact source the
  reviewer still needed, and whether it was never sent, did not fit or was not found. When no
  defect was found, **Resume verification** comes first.
  **Diagnose the problem** makes one model call, after you approve it, with a separate limit:
  `self_heal.allowance_usd` in `settings.yml`, $1.00 by default. If the agent had already
  finished its reply when the call went over the limit, the reply is checked and kept, and
  its cost line says so. The agent receives the diagnosis, summarized events and errors, any saved
  postmortem (labeled as a previous model assessment), and the Machina source behind it.
  Missing-source failures also include locally computed bundle budgets, missing ranges,
  whether the initial review requested them, and source-hash comparisons. Size estimates
  require an unchanged source file; unavailable evidence stays unknown. These facts
  displace source context within the existing input allowance. No extra model call is made.
  The agent returns one
  to three causes, each with a change and the cheapest test that could prove it. Choose one,
  write your own, or decline. Your choice is saved as `self-heal-request.md` in the run
  folder.
- **Diagnose again** makes another call, with the same limit, whenever no repair is open. The
  screen says what is new since the saved options, such as a postmortem, a repair you
  discarded, or changes to Machina. The agent also gets the earlier options, what you chose
  and how the repair's tests went. Nothing is replaced unless the call gives a usable reply.
  **Earlier options** stay readable, and are saved in `self-heal-history.yml`. Your earlier
  choice moves there too, so it never points at a new option.

### Repairing Machina

After you choose an option, **Repair Mirror with this change** runs it through the normal
flow: a contract you approve, the Builder, and a review. It is a paid run within your usual
allowance. The work happens in `Mirror/`, a copy of Machina inside its own folder, which Git
ignores. If `Mirror/` holds work you have not applied or discarded, Machina asks first on a
screen of its own. Every Machina repair screen shows the four steps and which one is next.

After each Builder round, Machina repeats the original failure and runs the new or changed
tests in Mirror, for free. If they fail, the output goes straight back to the Builder and no
review is paid for. Once they pass, another round starts only if the reviewer finds something
a normal run could hit, or something the repair broke. Rarer cases are listed under **Left
open** for you to judge. From the second review on, the reviewer checks its earlier objections
and the latest edits only.

If a limit, an error or you stop the Builder, its work stays in Mirror. If a command was still
running, the files that differ from before that command are put back, because a half-finished
command can leave them in any state. Copies of the work as it grew, including that last state, are in
`self-heal-work/` in the failed run's folder. **Check this repair → Continue this repair** then
goes on with the same contract: a new Builder call starts from those files, with new limits, and
no contract is paid for again. It needs the same Machina the repair was copied from.

1. **Prove the repair** is free and takes several minutes. It repeats the step that failed in
   your run, without and with the change. It also checks that the new test fails without the
   change and passes with it, then runs the whole suite in Mirror, except browser tests. A
   repair is **proven** only if the original failure is gone and a test covers it. If the
   failure still happens, the repair cannot be applied.
2. **Apply to Machina** copies only the tested files, after a backup, and tests again. Use
   ←/→ to read the exact change first. Restart Machina to use it. Nothing is committed.
3. **Undo the repair** restores the previous files, unless you have edited them since.

Two kinds of failure can be repeated: an agent reply that Machina rejected, and source
the reviewer asked for but did not get. For the second, in new apps and existing projects,
Machina saves the files the reviewer cited or asked for, up to 5 MB, in the failed run's folder. Other failures depend on a model,
so their repairs are at best **proven by a new test only**. You can apply such a repair, but
Machina does not mark the failure as repaired. Not enough room, not found, asked again, not named
and requests used up are separate failures, so fixing one never marks another as fixed.

Machina refuses to apply a repair that fails its tests, that changes dependencies or how code
is checked, or that was made from an older copy. Changes to the rules for diagnosis and self
healing appear on their own page, **Review the restricted changes**, and need a separate approval. Changes to
existing tests, permissions or spending limits are listed for you to approve. The Builder
runs with your own privileges, so Machina compares the original after every agent call and
stops if it changed.

On the command line:

```sh
npm run diagnose -- all              # every undelivered run, grouped by failure
npm run diagnose -- runs/<run>       # one run
npm run diagnose -- runs/<run> --postmortem
npm run diagnose -- --resolve <fingerprint> --test tests/<file>.test.ts
```

`diagnose` also checks rejected agent replies against the current code, and says when an
old failure would not happen today. It works for runs saved before the log existed, and
never changes them. `--resolve` runs the test and records the fix only if it passes and
no saved run still repeats the failure. If
the failure happens again, it is marked **returned after a fix**.

`events.jsonl`, `index.jsonl` and `failure.yml` have known credentials removed. Raw agent
output in `call-N/` does not, so keep treating run folders as private.

## Storage

Saved runs are kept within the limits in `settings.yml`. The block is optional; these are
the defaults:

```yaml
storage:
  max_total_gb: 2          # oldest, least useful runs are removed above this
  compress_after_days: 2   # logs and evidence are compressed, and stay readable
  min_free_disk_gb: 5      # below this, Machina cleans up, then refuses to start a run
```

When a run ends, Machina deletes installed packages and framework caches from its own copies
of the app. Source, lockfiles and builds stay, and an external project is never touched.

- `npm run storage` shows what is used and what a cleanup would remove. It changes nothing.
- `npm run storage -- --clean` does it now. Machina also does this at startup and after a run.
- **Pin this run** on a result keeps it. Saved apps and the runs they were built from are
  always kept.
- Runs saved before the log existed are listed separately, not counted and never removed.

## Offline replay

Offline replay checks a change to Machina against a run you already paid for,
without paying again. It reruns the current code on a saved external-project run
and answers each model call with the reply recorded for it. A call matches only
when its role and exact prompt text are the same as the recorded call at the same
position. The replay stops at the first call that differs and tells you why.

- **In the terminal:** choose **Setup and tools**, then **Offline replay: off** to
  turn it on. While it is on, a magenta `■ OFFLINE REPLAY` bar is shown on every
  screen, and New app, Open external project and resuming a past run are
  unavailable. Choose **Replay a saved run** and pick a run. The setting lasts
  for this session only; it is never saved and starts off at every launch. It
  doesn't need a ready runtime.
- **On the command line:** `npm run replay -- runs/<run>` prints the same outcome.

The result lists every call with its recorded and current prompt size, and its
status: `same`, `differs` or `live`. At a stop it shows:

- the cause: **Machina's input changed**, **project changed since recording:
  <paths>** (a file a review read has changed since), or **cause not recorded**
  for runs saved before file fingerprints were added
- the first line that differs, and the paths of the recorded prompt and the current
  one (`replay-call-N-current.txt`)
- any recorded calls the current code no longer makes

**Continue live** reruns the replay, then sends the differing call and any later
Specifier calls to the model. This costs money, and needs a ready runtime. The
screen shows the call's size and the recorded run's allowance first. The bar turns
yellow: `■ REPLAY → LIVE from call N`. On the command line, add `--live`. The Builder is
never called live: the replay stops if the change reaches implementation, so a
replay never edits the project.

Limits:

- Generated-app runs can't be replayed; their workspace is not saved round by round.
- External projects are edited in place, so a run with several Builder rounds
  replays until the first review whose files a later round changed. It stops
  there with **project changed since recording**, which is the expected result.
- Runs saved before per-capture browser records stop at their first browser
  capture with **recording predates per-capture browser records**.

Replays are written to `replays/` (ignored by Git), never to `runs/`. Each report
carries `replay: {from, live_from}`, and replays never appear in Saved apps or Resume.

## Current run behavior and artifacts

For generated apps and saved generated-app improvements, the controller defines
a criterion-ID contract, then runs a bounded conversation: Builder implementation,
clarification routing (a Builder question goes to the
Specifier and its answer is appended to an addendum for a fresh Builder), a
factory-observed `npm ci --ignore-scripts --no-audit --no-fund`, `npm run
build`, declared `typecheck` and focused `test:factory` checks on a separate source
snapshot, and a Specifier review that marks each
criterion met/unmet/uncertain and returns accepted/revise with up to three
cycles. Generated apps must provide package.json, package-lock.json, a build
script and static dist/ output. No backend or system-package installation is
supported for generated apps. External projects use source review and approved
browser evidence instead; Machina does not run their installation/build/test scripts.

A run ends with one of `agent_reviewed`, `verification_needed`, `limit_reached`,
`blocked`, `error` or `interrupted`. For generated apps, `agent_reviewed` requires
an accepted review with every criterion met and passing required factory checks.
External projects require every criterion met through source review and any approved
current browser assertions; no factory build or tests run. Machina repair runs have
a separate rule: passing trial checks and no blocking review objections can end
review with other findings retained as notes. A reviewed repair still needs separate
proof and explicit application. See the [status reference](architecture.md#final-statuses).

A failing generated-app build is recorded as an observed outcome and feeds revision.
Cycle, clarification, per-call, overall-time and accounting limits bound the run.
Focused tests are factory-executed; their contents are written by the Builder.

Contracts distinguish **requested changes** from **preservation constraints**, and
freeze a verification method for each criterion before implementation:

- **Source**: inspect delivered source. Saved generated-app improvements include
  a factory-observed source diff. External projects use bounded pre-edit context
  and current source, without a complete diff or proof that unlisted files are unchanged.
  Unchanged assets and referenced lockfiles do not require a new browser audit.
- **Test** (generated apps): run focused, noninteractive `npm run test:factory` assertions that
  import actual application code. Behavioral changes such as validators use this
  method. Missing or failing tests prevent acceptance even if an agent says ready.
- **Build** (generated apps): independently install/build and verify `dist/index.html` exists.
  An existing `typecheck` script is also run by the factory.
- **Browser**: external web UI requirements can be verified by controller-operated
  Chromium when approved in the contract. Observed failures trigger repair;
  missing collectable evidence gets one bounded follow-up. Generated-app browser
  criteria and native assistive-technology audits remain outside this capability.

The reviewer cannot add a browser/device/accessibility audit to a source/test
criterion after implementation. A typed evidence-gap contract catches this drift
and permits one bounded reviewer correction, reusing the same source and checks
without another Builder/build cycle. Required test coverage gaps are implementation
work; optional unrequested browser observations are advisory. Simple edits should
normally have 3–6 focused criteria, rather than a fresh audit of unchanged features.

A passing build whose review has only `uncertain` criteria and no `unmet`
criteria ends as **Build ready · verification pending** after that cycle. It saves
a criterion-specific checklist and offers **View pending checks**; the controller
collects available missing browser evidence for external projects before stopping.
Missing evidence alone is not a reason for another code revision.
Actual implementation defects (`unmet`) still trigger revisions. If a subsequent
revision produces identical source and identical verdicts, the controller stops
before spending another Builder call. The cycle cap remains the final bound for
source changes that still fail to satisfy the contract. Pending verification is
not acceptance and does not claim browser or assistive-technology checks passed.

**View pending checks** lists every criterion by title. Open one for its whole wording and the
reviewer's whole evidence. If you checked an unproven criterion yourself, choose **I checked
this: it works**; a note is optional. Once none is open, the run is shown as complete, *confirmed
by you*, also in **Saved apps**, and it is no longer offered for resuming. This also works on runs
opened from **Past runs**, where the diagnosis stays available. No model is called.
**It does not work** puts what you saw in the next change request for you to edit and send.

Your confirmations are saved in `confirmed.yml`; `report.yml` and the reviewer's verdicts do not
change. They count only while the files the Builder changed and the review cites stay the same.
A criterion found wrong cannot be confirmed, nor can any other while one is found wrong.

Run folders contain request/settings YAML, exact prompts and replies, raw runtime
logs, role summaries, a readable transcript, source/check directories when
reached, bounded build logs, and report.yml. Builder claims are self-reported;
install/build/test outcomes are factory-observed. Unknown reported cost remains
unknown while call/time limits remain active; it is never treated as zero. Saved logs
can contain your request, generated source and model output: treat them as
private project data. Credential contents are not intentionally read or logged.

## Local execution limitations

Generated commands execute with your local user privileges. Separate directories,
role instructions, runtime permissions and artifact hashes are not an OS security
boundary. Generated builds can access host files, stored credentials and the
network. Ignoring dependency lifecycle scripts does not make a build script safe.
Model credential environment variables are not deliberately forwarded to builds.

Docker isolation, credential-free execution, adversarial containment and hard
CPU/memory/process caps are deferred. Cleanup covers tracked process groups;
processes that deliberately detach outside those groups remain a known local-PoC
limitation. Machina reports a cleanup failure if a tracked group is still alive.
Focused automated tests are factory-observed. External-project Chromium assertions
are also factory-observed where recorded; native assistive-technology verification
is not claimed.


## External web inspection and verification

Run `npm run setup:browser` once to provision Chromium. Open an external project
and approve criteria that need browser evidence. Browser work starts after approval;
its planning, inspection, and verification use the run's existing limits. Source-only
criteria do not start a browser. Colors, tokens, and other behavior settled by source
normally use source review; canvas output, timing, and runtime interaction can need
browser evidence.

### Server setup

Machina matches listening processes to the selected directory using `lsof` and `ps`
on macOS/Linux, confirms HTTP readiness, and discovers the URL. It does not guess
from a familiar port. Multiple plausible servers are an explicit blocker.

If no server is running, automatic startup supports direct `next dev` or `vite`
commands with installed local dependencies. Custom wrappers, missing dependencies,
and `predev`/`postdev` hooks are not executed or bypassed. Start such a project's
server yourself before verification. Existing servers remain running; servers
started by Machina are stopped at the end of the run or on cancellation.

### Inspection and acceptance

Before initial implementation, discovery can supply current targets and reference
evidence to the Builder. The full initial acceptance plan is made after the Builder
submits, using post-edit source and the rendered app. Subsequent Builder revisions
receive the existing plan and observed problems. A resume refreshes evidence against
current files instead of treating old observations as a pass.

Plans support navigation, hover/click/fill, revealing an observed target, scroll,
bounded waits, styles, attributes, target/reference comparisons, bounds, up to four
viewports, and reduced-motion emulation. Fresh contexts do not import your cookies
or local storage. Off-origin navigation and non-GET network requests are blocked;
authentication and POST-dependent workflows are unsupported.

Up to six bounded current PNG screenshots can accompany DOM/style evidence in
model calls. The installed CLI and selected model must support image inputs.
Only actual attachments count as supplied images. Screenshot paths by themselves
are not viewed evidence. Results cover exercised states and assertions; they do
not prove continuous animation, whole-project visual correctness, or native
assistive-technology behavior.

### Blockers and revisions

Readiness is separate from product acceptance. A hidden reference, missing selector,
authentication requirement, or unavailable WebGL can block a comparison without
showing a product defect. One constrained diagnosis attempt per blocked check may
adjust prerequisites and retry affected states; it cannot change approved assertions,
expected values, or viewports. Complementary evidence is retained. Resuming does not
repeat diagnoses already made for the same blockers. WebGL-unavailable checks are
not sent for diagnosis.

Fresh post-edit application exceptions, hydration failures, development error overlays,
and server failures go directly back to implementation before paid planning or formal
review. The same error already observed on that route before editing stays an explicit
prerequisite. Failed acceptance assertions also return for repair. Missing evidence
alone ends with **verification needed**, naming the affected criteria and blockers.
Unchanged source and findings stop repeated implementation attempts.

Reviewers can ask for missing source lines, names, or files, up to three retrievals
per round for generated and external projects. Each retrieval costs another review
call and must add requested evidence while retaining supporting excerpts. Requests
that do not fit, repeat without adding evidence, or exhaust limits stay explicit in
`source-requests-N.yml`.

### Saved evidence and local checks

Browser captures are saved as `browser-capture-K.yml`; plans and diagnoses have their
own YAML records, and screenshots live in `browser/`. `verification-N.yml` records
implementation findings. The result separates observed browser assertions from agent
review and builds/tests that did not run. Time and cost separates planning, diagnosis,
and formal review.

`npm run test:browser` runs local Chromium/server fixtures without model calls. These
checks are opt-in and need the browser installation and localhost process access.
For implementation details, see [browser verification internals](browser-verification.md).


## Machina introspection

Choose **Machina** after **Saved apps** to review suggestions or run introspection.
Opening this screen, suggestions, evidence and **Past introspections** is free.
Machina collects new production runs only. It can suggest investigation after three
review retrieval calls, two readiness diagnosis calls, a failure recurring in three
attempts, or rejection of an accepted result. A suggestion identifies observed
work; it does not prove a Machina defect or an improvement opportunity.

Suggestions offer **View evidence**, **New introspection about this**, **Remind me in 7 days**
and **Dismiss**. Suppression survives restart. Matching new evidence is required
for renewal, with at most one renewed hint per issue per seven days. At most one
quiet advisory appears during a run; it does not interrupt approval or move focus.
**View Machina's suggestion** on a result opens saved information without a call.

**New introspection** opens a free screen that says what will be read, what you get,
and what it can cost. It warns when few runs are recorded, because the answer may then only
ask for more evidence. **All limits** lists the technical bounds. **Start introspection
(paid)** starts the assessment. It uses
at most two calls (the second only corrects schema or citations), 180 seconds,
20 recent run summaries, three historical detailed examples and the previous
30 days. Settings can lower these bounds. There is no automatic paid assessment,
concurrent application editing or automatic experiment execution.

Ctrl+C cancels introspection through the existing process cleanup path. Completed
facts, attempted calls and known/unknown cost remain saved even on interruption,
limits, invalid output or stale source. A result opens with how it ended, a one-sentence answer,
what to do next and why. Then comes one finding
per page: how certain the agent is, what it suggests and what would prove it wrong. Other
explanations and a draft experiment follow on their own page. Anything longer than a glance is
shortened first and given in full on a later page. **Evidence** holds the runs and
files it read and what it could not cover; **Time and cost** holds the rest. Use left/right to
switch sections and `[`/`]` for more pages. **No change recommended** and **More evidence needed**
are normal outcomes. A draft Mirror experiment is a proposal with unverified
benefits; it cannot start a general optimization run. Eligible failed runs can
link to the existing **Machina repair options** flow, for the run the finding cites.

Introspection knows which failures you already repaired, and when. It treats those as
history, reads open failures first, and is told when a failure came back after a repair. A
finding about a failure with a later repair says **Already fixed** and offers no repair link,
even if you repaired it after the introspection. Repairs recorded with **Apply to Machina**
or the diagnose command count.

Optional settings (existing configurations remain valid):

```yaml
self:
  enabled: true       # free advisory collection; false disables collection
  allowance_usd: 0.50 # independent of application allowance
  # runtime: codex   # otherwise follows the selected Machina runtime
  # limits:          # advanced settings may only reduce the hard ceilings
  #   calls: 1
  #   seconds: 120
```

Codex reports no dollar cost, so its dollar allowance cannot enforce a spending
ceiling; call and time limits still apply. An invalid response with unknown cost
cannot authorize another call. Settings under `self.limits` include `window_days`,
`runs`, `detailed_runs`, `reads`, `history_bytes`, `history_characters`,
`retrieval_seconds`, `calls`, `seconds`, `source_files`, `source_reads`,
`source_bytes`, `source_seconds` and `prompt_characters`.

Private observations and sessions live in ignored `.machina/self/`, independently
of run evidence. `MACHINA_SELF_DIR` selects another real directory. The store keeps
at most 100 recent summaries, 100 suggestions, 20 terminal sessions and 50 MiB of
managed storage; active runtime output is capped. It never removes application
runs. Missing artifacts and incomplete collection remain explicit. Interrupted
sessions are not resumed or restarted automatically: a new assessment requires a
new explicit paid start.

## Troubleshooting

| Symptom | Next step |
| --- | --- |
| Unsupported Node or misleading terminal-test failures | Activate the version in `.nvmrc`, then run `npm ci` again. |
| Python/runtime readiness fails | Install `requirements.txt` into `.venv`, or set `MACHINA_PYTHON` to a compatible environment. Check the selected CLI's version and normal account login. |
| Coding CLI controls are unsupported | Read the readiness blocker. Use a CLI that exposes the required controls; do not remove permission flags to force it to run. Readiness does not certify a live model call. |
| Noninteractive startup rejected | Use a real terminal with TTY input/output, outside CI, and without `TERM=dumb`. `npm start -- --help` works without a session. |
| Chromium missing | Run `npm run setup:browser` in Machina before browser verification. |
| Project server missing or ambiguous | Start the app through its own documented setup, verify `lsof`/`ps` are available, and leave only one project-associated candidate. |
| Insufficient free disk | Inspect `npm run storage`; pin work to retain before considering `npm run storage -- --clean`. |
| Work saved but verification incomplete | Read the named pending checks and blockers. Confirm only what you checked yourself, or resume eligible verification with fresh limits. |
| Cost is “not reported” | Unknown provider cost is not zero. Use time and call bounds; Codex has no enforceable dollar ceiling here. |
| Cleanup failure | Stop starting new work and inspect the reported process/server problem. Do not treat the result as successful cleanup. |

For ordinary bugs, use the [bug report template](https://github.com/manuelro/machina/issues/new?template=bug_report.md)
with sanitized reproduction steps. Use [security reporting](../SECURITY.md) for
sensitive findings. Contributor setup and opt-in checks are in [CONTRIBUTING.md](../CONTRIBUTING.md).
