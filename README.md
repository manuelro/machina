# Machina

**Contract-driven software delivery with AI agents.**

Machina turns a plain-language request into a built and tested web app. One agent
specifies, another implements, and a TypeScript controller owns every decision in
between: what runs, what passes, what goes back and when to stop.

Coding agents are capable implementers and unreliable judges of their own work.
Machina separates the two. Requirements are agreed before code is written, builds and
tests run outside the agents, and a failing check overrides any claim of success.

It runs on the Claude Code or Codex CLI you already use, in a codebase designed to be
read, changed and extended.

## Engineered for control

| Principle | In practice |
| --- | --- |
| **Code owns the loop** | Agents never choose the next step or start each other. |
| **Contracts before code** | Numbered criteria, approved by you, drive the build and the review. |
| **Evidence over claims** | Machina runs the build and tests; failures return with the evidence. |
| **Typed boundaries** | Every agent reply is validated against a schema before it is used. |
| **Bounded by design** | Rounds, questions, time and spending all have limits. |
| **Auditable runs** | Prompts, replies, checks, costs and verdicts are saved. |

The full loop is covered by more than 170 tests that use scripted agents or a fake CLI,
so they need no account and make no model calls.

## Quick start

See the whole loop first, with scripted agents and real checks. It needs Node 24.24 or
a later 24.x, and no AI account.

```sh
npm ci
npm run demo
```

Both agents claim the first version works. Machina runs the app's tests and disagrees:

```text
✔ Contract   5 criteria, approved by you
✖ Round 1    Tests failed → sent back to the Builder
             ✖ AC-03 rejects empty and blank names
✔ Round 2    Build and tests passed → accepted
```

### Build your own app

> **Generated code runs on your computer with your user privileges.** There is no
> sandbox: it can reach your files, stored logins and network. Use a machine or
> account where that is acceptable.

You also need Python 3.10 or later, and either
[Claude Code](https://code.claude.com/docs) or the Codex CLI, installed and signed in.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
npm start
```

Choose **New app** and describe it, or talk the idea through first. Nothing is built
until you approve the contract. Runs use your Claude or Codex allowance; set the
runtime and limits in `settings.yml`.

## How it works

```text
request ─▶ Specifier writes a contract ─▶ you approve it
                                               │
              ┌────────────────────────────────┘
              ▼
        Builder writes the app ◀───────────────┐
              ▼                                │
        Machina installs, builds, tests        │ evidence of what failed
              ▼                                │
        Specifier reviews every criterion ─────┘
              ▼
        accepted, or stopped with a reason
```

The same loop changes an existing app: the contract then also lists what must keep
working, with a plan of the files to add, change or remove.

## Extend it

| To change | Start with |
| --- | --- |
| What the agents are told | [`prompts/`](prompts/), plain Markdown |
| What they may reply | [`src/factory/messages.ts`](src/factory/messages.ts) |
| How apps are checked | [`src/factory/check.ts`](src/factory/check.ts) |
| The loop | [`src/factory/controller.ts`](src/factory/controller.ts) |

[Architecture](docs/architecture.md) explains how these fit together.

## Scope and safety

Machina is at an early stage, and its limits are explicit:

- **Static web apps only:** npm, a build script and a `dist/` folder, with no backend.
- **No sandbox:** generated code runs with your user privileges.
- **"Accepted" is not independent proof.** It means the build and tests passed and an
  agent reviewed the source. The Builder writes those tests, and nothing checks the app
  in a browser.
- **Platforms:** tested on macOS. Linux is expected to work; Windows is untested.

**Planned next:** acceptance tests the Builder cannot edit, browser checks, a Docker
mode, and targets beyond static web apps.

## Documentation

- [Architecture](docs/architecture.md): roles, loop, messages, run folder, trust boundaries
- [Usage](docs/usage.md): the full operator guide
- [Contributing](CONTRIBUTING.md): setup, tests, branches and commits
- [History](docs/history/README.md): the original design and early results

## License

[MIT](LICENSE)
