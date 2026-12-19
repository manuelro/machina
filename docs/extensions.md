# Extending Machina

Machina currently exposes internal TypeScript dependencies, not a packaged or
versioned plugin API. Start with a small working integration and discuss broader
provider or application-target changes in an issue before implementing them.
See [architecture](architecture.md#subsystem-ownership) for responsibility boundaries.

## Run a custom check without a model

[examples/custom-check.ts](../examples/custom-check.ts) wraps the standard generated-app
checker and verifies the built page's title. It uses the real controller and the
existing scripted habit-tracker agents. It never calls Claude or Codex, needs no
Python or account, and writes artifacts to a fresh system temporary directory.
It runs local sample build/test commands and npm installation, which can need network access.

From a checkout prepared with `npm ci` and the Node version in `.nvmrc`:

```sh
node --import tsx examples/custom-check.ts
```

The first round fails the sample app's deliberate blank-name test. The second
round repairs it and checks the title. Expect `Result: agent_reviewed` and exit 0.
The printed `report.yml` path lets you inspect real check evidence. Agent replies,
usage and costs are scripted; successful execution is not evidence of live model quality.

Exercise the failure path:

```sh
MACHINA_EXAMPLE_TITLE='A different title' node --import tsx examples/custom-check.ts
```

Expect exit 1 and a run that is not accepted. The saved check identifies the title
mismatch even though the scripted reviewer claims success. The sample stops within
two rounds; it cannot fall back to a paid agent. Remove the printed temporary
directory yourself when finished with its evidence. No existing `runs/` content is used.

## How the extension works

`CheckFn` is the signature of `checkBuild`. Its inputs are the workspace, run
directory, check-time allowance, cancellation signal, round, and required checks.
The implementation calls `checkBuild(...args)` first and returns its result
unchanged when a standard check fails. When they pass, it reads the actual built
HTML and appends a `build` observation with a reason and a local log.

The result retains snapshots, build location, command results, and all standard
checks. The additional assertion can change overall `passed` to false without
claiming that npm's build failed: `buildPassed` still describes the build itself.
It does not add a new evidence kind, alter message schemas, or change runtime flags.
Its `command` field labels the in-process assertion; no extra subprocess is launched.
The controller applies failing check evidence before deciding whether to accept.

The title is a convention for this fixed example. In real work, custom assertions
must implement an approved contract requirement rather than silently adding scope.
Use `checkedCommand` and the remaining phase allowance when a check needs an
external command; honor cancellation and include its time in the existing budget.
This example's added check is only a small local file read, not a second build phase.

## Keep replacements compatible

- Supply an `agent` explicitly for offline examples. Omitting it uses the real runtime.
- Instantiate a fresh scripted agent for every run; its conversation is stateful.
- Use `demo: true` for scripted examples so they are not production observations.
- Isolate artifacts and temporary projects; do not use personal saved runs as fixtures.
- Preserve unsuccessful results and original check evidence. A positive model reply
  cannot override a failed observation.
- Keep operator approval in real workflows. The example auto-approves only its fixed demo.

## Other extension points

| Change | Entry points | Verification |
| --- | --- | --- |
| Prompt wording | `prompts/*.md`, `promptInputs` and `agreementSteps` in `prompts.ts` | `tests/prompts.test.ts`; observed live prompt quality requires separately authorized calls. |
| Agent reply | Schemas in `messages.ts`, then controller use | Schema rejection and controller tests with scripted replies. |
| Runtime replacement | `AgentFn`, `AgentRequest`, `RuntimeResult` | Preserve status, accounting, abort behavior, events, artifacts, and role permissions; see bridge/Python tests. |
| Browser/server replacement | `ControllerDeps.browser` and `.server` | `tests/browser.test.ts`; real Chromium coverage is opt-in. |
| Terminal service | `Services` and injected `backend` | Terminal/UI fixtures and actual PTY checks. |

Factory filenames above are under `src/factory/`, runtime contracts are in
`src/runtime/bridge.ts`, and terminal services are in `src/cli/ui/app.tsx`.
Adding a generated-app target requires coordinated prompt, check, and preview
changes. A new provider also touches settings, wire contracts, and Python provider
handling. These are deliberate project changes, not a registration-only API.
