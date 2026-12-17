# Contributing

Machina is meant to stay small enough to read in one sitting. Changes that make it
clearer, safer or easier to extend are very welcome.

## Setup

```sh
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

Use the Node version in `.nvmrc`. Other major versions fail the terminal tests.

## Checks

```sh
npm run typecheck
npm test               # Python, then TypeScript; about two minutes
npm run test:bridge    # TypeScript only; much faster
npm run demo           # the whole loop, with scripted agents
npm run runtime:probe  # is your Claude or Codex CLI ready? no model calls
```

None of these call a model or need an account. Please keep it that way: tests use
scripted agents, or a fake CLI.

## Conventions

- **Code controls the loop.** Agents must not choose the next step or start agents.
- **Never report more than was observed.** Unknown stays unknown, and a claim by an
  agent is labeled as one.
- **Prompts live in `prompts/`,** not in TypeScript.
- **Each message has one definition,** in `src/factory/messages.ts`.
- **Add an extension point only with a working example that uses it.**
- If you change the loop, update `docs/architecture.md` and check that the demo
  still tells the truth. Its script is in `src/demo/agent.ts`.

## Branches and commits

`main` is the only permanent branch and should always work. Branch from it with a short
name such as `feat/compare-runs`, `fix/codex-login` or `docs/setup`.

Commit on your branch as often as you like, with any messages. A pull request is
squash-merged, so it becomes one commit on `main` and its title becomes the message.
Write that title as a [Conventional Commit](https://www.conventionalcommits.org):

```text
fix(cli): keep the contract when the brief is unchanged
```

- **Types:** `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `ci`. Add `!` for a
  breaking change, as in `feat!: rename the settings file`.
- **Scope** is optional: `cli`, `factory`, `demo`, `prompts` or `runtime`.
- **Summary:** imperative, about 50 characters, no full stop.

## Pull requests

Keep each one to a single change. Say what changed, why, and how you checked it. If you changed a prompt, describe what
you saw in real runs, since the tests cannot judge prompt quality.

Run folders can contain your prompts, source code and local paths. Review and trim
them before attaching anything to an issue.

## Releases

For maintainers: update the version in `package.json` through a pull request, tag the
merged commit (`v0.1.0`) and publish a GitHub release. Until `1.0`, breaking changes
are allowed, but the release notes must list them.
