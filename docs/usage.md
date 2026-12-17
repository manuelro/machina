# Using Machina

The full operator guide. For a quick start, see the [README](../README.md).

## Setup

Use Node **>=24.24.0 <25** and Python **>=3.10**. If you already use nvm:

```sh
nvm install
nvm use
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
also switch the runtime in-session from the menu ("Switch runtime (→ …)"); this is
a session-only selection that re-probes readiness and never rewrites settings.yml
or switches silently. Limits must be positive and within the fixed maximums in `src/factory/settings.ts`.
The factory UI dependencies do not constrain the Builder's app framework.

Install the chosen CLI using its normal setup and sign in locally with
`claude auth login` or `codex login`. Machina checks existing account login and
does not launch a login flow, copy credentials, change the configuration home,
select API-key authentication, or silently fall back to a different runtime.

Runtime readiness validates the installed CLI's local role/tool controls and
existing account login. Codex does not supply a
dollar cost for these runs; call counts, time budgets and known-cost accounting
remain active. The result details retain the accounting provenance.

## Demo

`npm run demo` runs one fixed request with scripted agents. The controller,
install, build, tests, limits and screens are the real ones. It needs no
`settings.yml`, Python, agent CLI or login.

Both agents claim the first version is finished. One of the app's own tests fails
when the factory runs it, so the work goes back to the Builder and passes on the
second round. Choose **Improve this app: add deleting** on the result to see how a
change to an existing app is reviewed and built. Choose **Run the demo, starting with
a chat** for a scripted conversation; press Enter to send each prepared message. **Talk it through** on the contract
shows the same for a finished contract: the first message changes nothing, the second does. Demo runs are saved in `runs/` and labeled in `report.yml`. They
have no `call-N/` folders, and are left out of **Saved apps** and time estimates.

## Operator session

```sh
npm start
```

Readiness checks settings, Node/npm, Python dependencies, the selected CLI and
existing login, and a writable runs location. These checks do not make model
requests. When blocked, fix the prerequisite and choose **Recheck readiness**
without relaunching.

- Use arrow keys and Enter to choose a menu item.
- **Saved apps** lists generated applications by a readable app name, newest first.
  Improvement requests are grouped with their original app and never become
  separate entries. Contract-only attempts are excluded; opening an app selects
  its latest accepted revision or current passing build with verification
  pending. Pending builds are labeled explicitly. Without a usable revision,
  the original generated source is opened. Opening one shows the saved
  app overview, stack, current source areas and its historical change plan when
  available. Choose **View details** for the build evidence,
  **Preview app in browser** to run it, or **Improve this app** to propose changes.
- **Preview servers** lists running Machina previews across operator sessions and
  projects for your local user. Select a server to stop it, or choose **Stop all
  preview servers**. This stops the servers while keeping their CLI sessions open.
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
- **View details** has three pages; switch with **←/→** and leave with **Esc/Ctrl+C**:
  - **What happened:** each round's checks, what failed, and why the run stopped.
  - **Criteria:** every requirement and how it was checked. Anything unmet or
    unproven comes first, with its evidence.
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
Choose **Preview app in browser** (selected initially for a passing build) to
inspect it, or **Improve this app** to continue working on it. Improvements use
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

## Current run behavior and artifacts

The controller defines a criterion-ID contract, then runs a bounded conversation:
Builder implementation, clarification routing (a Builder question goes to the
Specifier and its answer is appended to an addendum for a fresh Builder), a
factory-observed `npm ci --ignore-scripts --no-audit --no-fund`, `npm run
build`, declared `typecheck` and focused `test:factory` checks on a separate source
snapshot, and a Specifier review that marks each
criterion met/unmet/uncertain and returns accepted/revise with up to three
cycles. Generated apps must provide package.json, package-lock.json, a build
script and static dist/ output. No backend or system-package installation is
supported.

A run ends with one of `agent_reviewed`, `verification_needed`, `limit_reached`,
`blocked`, `error` or `interrupted`. `agent_reviewed` requires an accepted review with every criterion
met under its approved evidence method and passing factory checks. Focused tests
are independently executed; native browser observations are separate. A failing build is recorded as an observed
outcome and feeds revision. Cycle, clarification, per-call, overall-time and
accounting limits stop the run honestly without retries or invented acceptance.

Contracts distinguish **requested changes** from **preservation constraints**, and
freeze a verification method for each criterion before implementation:

- **Source**: inspect delivered source and the factory-observed source diff.
  Unchanged assets and referenced lockfiles do not require a new browser audit.
- **Test**: run focused, noninteractive `npm run test:factory` assertions that
  import actual application code. Behavioral changes such as validators use this
  method. Missing or failing tests prevent acceptance even if an agent says ready.
- **Build**: independently install/build and verify `dist/index.html` exists.
  An existing `typecheck` script is also run by the factory.
- **Browser**: only for real-browser/native accessibility verification explicitly
  requested as acceptance evidence. The contract gate identifies it as external;
  Builders do not repeatedly launch browsers or request elevated permissions.

The reviewer cannot add a browser/device/accessibility audit to a source/test
criterion after implementation. A typed evidence-gap contract catches this drift
and permits one bounded reviewer correction, reusing the same source and checks
without another Builder/build cycle. Required test coverage gaps are implementation
work; optional unrequested browser observations are advisory. Simple edits should
normally have 3–6 focused criteria, rather than a fresh audit of unchanged features.

A passing build whose review has only `uncertain` criteria and no `unmet`
criteria ends as **Build ready · verification pending** after that cycle. It saves
a criterion-specific checklist and offers **View pending checks**; the controller
does not send missing browser evidence back to the Builder as a code revision.
Actual implementation defects (`unmet`) still trigger revisions. If a subsequent
revision produces identical source and identical verdicts, the controller stops
before spending another Builder call. The cycle cap remains the final bound for
source changes that still fail to satisfy the contract. Pending verification is
not acceptance and does not claim browser or assistive-technology checks passed.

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
Focused automated tests are factory-observed; native browser and assistive-technology verification are not claimed unless an explicit external check supplies that evidence.
