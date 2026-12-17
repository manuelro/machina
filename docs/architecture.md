# Architecture

Machina turns a plain-language request into a static web app. Two AI agents do
the thinking and writing; ordinary TypeScript decides what happens next.

```text
 Terminal UI            src/cli/
     │  request, approval, cancel
     ▼
 Controller             src/factory/controller.ts     the loop, limits and routing
     ├── prompts        prompts/*.md                  what each agent is told
     ├── messages       src/factory/messages.ts       what each agent may reply
     ├── checks         src/factory/check.ts          install, build, typecheck, tests
     └── bridge         src/runtime/bridge.ts
             │  one JSON request in, JSON lines out
             ▼
         Transport      python/machina_runtime/       one CLI call, then exit
             │
             ▼
         claude or codex CLI
```

## Principles

- **Code controls the loop.** An agent returns one reply; it never starts another
  agent or chooses the next step.
- **Replies are validated** before they affect anything.
- **Observed beats claimed.** A failing factory check overrides a positive review.
- **Stopping is explicit.** Every run ends with a status and a reason.
- **Every call is fresh.** Context comes from saved files, not agent memory.

## Roles

| Role | Job | Access |
| --- | --- | --- |
| Specifier | Writes the contract, answers questions, reviews the result | Supplied text only |
| Builder | Writes the app | Edits files and runs commands in the run's `workspace/` |

Both roles use the same runtime during a run. The Specifier's lack of tools is
enforced through runtime flags where available, and by rejecting replies that
used tools. For Codex, that second check detects a violation; it cannot prevent one.

## The loop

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
correction call, without rebuilding. Machina cannot run browser checks, so
`browser` criteria always stay pending.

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

Limits on cycles, questions, time and known cost come from `settings.yml` and are
checked before each call. Their maximums are fixed in `src/factory/settings.ts`.

### Final statuses

| Status | Meaning |
| --- | --- |
| `agent_reviewed` | Every criterion met in review, and all factory checks passed |
| `verification_needed` | Checks passed, but some criteria lack evidence |
| `limit_reached` | A cycle, question, call, time or cost limit ended the run |
| `blocked` | An agent or the controller could not continue usefully |
| `error` | The runtime, a reply or the factory failed |
| `interrupted` | The operator cancelled |

`agent_reviewed` is not independent proof. The Builder writes the tests that
`test:factory` runs, and an agent reviews the source.

## Prompts

| Template | Used for |
| --- | --- |
| `policy.md` | Rules for criteria and evidence, included in the contract prompt |
| `execution-contract.md` | What a generated app must provide |
| `existing-app.md` | Source context when improving an app |
| `specifier-chat.md` | Talking an idea through and keeping the brief |
| `specifier-contract.md` | Request to contract |
| `specifier-clarify.md` | Answering a Builder question |
| `specifier-review.md` | Reviewing source and check results |
| `specifier-review-correction.md` | Correcting a review that raised the bar |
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

## Run folder

Each run gets its own folder in `runs/`:

| Path | Contents |
| --- | --- |
| `request.yml`, `settings.yml`, `execution-contract.txt` | Inputs |
| `spec.yml`, `change-plan.yml`, `addendum.md` | Contract, plan and clarifications |
| `message-N-prompt.txt` | Exact text for call N |
| `call-N/` | What the transport received and returned, including raw CLI output |
| `messages.jsonl`, `transcript.md` | All handoffs, for machines and for people |
| `workspace/` | The app as the Builder left it |
| `source-N/`, `check-N/`, `check-N.yml` | Checked snapshot, its build, and the results for cycle N |
| `review-N.yml` | Review of cycle N after factory checks are applied |
| `chat/` | The conversation and brief, when the run started with a chat |
| `report.yml` | Outcome, reason, limits, cost and prompt hashes |

Demo runs have no `call-N/`. Improvement runs also have `base-source/`, `base-context.txt`, `base-app.yml` and
`source-diff-N.yml`. The controller fingerprints contract, prompt and transcript
files around every agent call, and stops with an error if one changes.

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
| The inputs a prompt can use | `promptInputs` in `prompts.ts`, and its `render` call in `controller.ts` |
| What an agent returns | `messages.ts`, then the code in `controller.ts` that uses it |
| Factory checks | `check.ts`, and `factoryCheckSchema` in `evidence.ts` |
| Live progress on screen | `progress.ts`, then `src/cli/ui/progress.tsx` |
| CLI flags or event parsing | `python/machina_runtime/runtime.py` |
| The loop itself | `createApp` in `controller.ts` |

`createApp` accepts replacement `agent`, `check` and `prompts` dependencies, so the
whole loop can run without a model. `src/demo/agent.ts` is a complete example, and
`tests/controller.test.ts` covers the other paths.

Supporting another type of app currently means editing the prompts, `check.ts` and
the preview together. Separating them is part of [what comes next](../README.md#scope-and-safety).
