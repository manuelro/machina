# Contributing

Help make Machina clearer, more reliable, and easier to extend. Documentation,
reproductions, scripted fixtures, and code changes are all useful contributions.
Participation follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Set up a checkout

You need Git, Node **>=24.24.0 <25** with npm, and Python **>=3.10** with venv
support. Use a macOS or Linux terminal. The process and terminal tests use POSIX
facilities. CI selects Python 3.12 and the Node version in `.nvmrc`.

Fork [the repository](https://github.com/manuelro/machina) on GitHub, then clone
your fork (replace `YOUR-USER`):

```sh
git clone https://github.com/YOUR-USER/machina.git
cd machina
git remote add upstream https://github.com/manuelro/machina.git
# If you use nvm:
nvm install
nvm use
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
git switch -c fix/describe-the-problem
```

Without nvm, install a supported Node version before `npm ci`. Other major
versions fail terminal tests misleadingly. An AI account and coding CLI are not
needed to contribute or run tests.

## Checks

Run commands from the repository root:

```sh
npm run typecheck
npm run test:bridge    # TypeScript suite, including scripted controller/UI checks
npm test               # Python then TypeScript; allow several minutes
npm run demo           # interactive demo; scripted agents, real app checks
```

For browser changes, provision Chromium and run the opt-in fixtures:

```sh
npm run setup:browser
npm run test:browser
```

Browser fixtures need localhost servers, Chromium, and `lsof`/`ps` for process
discovery. The default CI matrix does not enable these opt-in tests. Report
whether you ran them when changing browser behavior.

These commands make no model calls. The demo and generated-app checks run local
builds; dependency installation may need network access. `npm run runtime:probe`
checks an installed coding CLI and its existing login without a model call, but
it is not required for contributions. See [troubleshooting](docs/usage.md#troubleshooting)
if environment checks fail.

## Find a first contribution

Start with a reproducible bug or a confusing instruction you encountered. Browse
[open issues](https://github.com/manuelro/machina/issues) and ask for clarification
on scope when needed. A useful small issue identifies the observed behavior, the
expected behavior, relevant files, and a way to verify the change. If an issue
has no reproduction yet, supplying one is a contribution.

| Area | Start here |
| --- | --- |
| Loop, limits, and decisions | `src/factory/controller.ts`, `tests/controller.test.ts` |
| Agent replies and instructions | `src/factory/messages.ts`, `src/factory/prompts.ts`, `prompts/` |
| Source selection and retrieval | `bundle.ts`, `source-context.ts`, `review-source.ts`, `tests/context.test.ts` |
| Browser verification | `browser.ts`, `browser-readiness.ts`, `project-server.ts`, `tests/browser.test.ts` |
| Saved runs, recovery, and repair | `saved-run.ts`, `recovery.ts`, `repair.ts` under `src/factory/` |
| Introspection | `self-observer.ts`, `self-signals.ts`, `self-store.ts`, `self.ts` under `src/factory/` |
| Terminal interface | `src/cli/ui/`, `tests/cli.test.tsx` |
| Runtime transport | `src/runtime/bridge.ts`, `python/machina_runtime/`, `python/tests/` |

Factory filenames without a directory above are under `src/factory/`.
Read the [architecture](docs/architecture.md) before changing the loop. The
[extension walkthrough](docs/extensions.md) shows how to exercise a custom check
without an account.

## Scope and decisions

Repository owner [@manuelro](https://github.com/manuelro) maintains the project
and makes final scope and merge decisions. Use [Discussions](https://github.com/manuelro/machina/discussions)
for questions, issues for actionable proposals/bugs, and PRs for review, so future
contributors can find the reasoning. Use the private
contacts in [SECURITY.md](SECURITY.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
for sensitive reports. There is no guaranteed review or support response time.

Small fixes and documentation corrections can go directly to a PR. Discuss new
providers, application targets, public extension APIs, dependency changes, or
changes to permissions, spending, verification, and saved formats in an issue
first. State the user problem, alternatives, compatibility impact, and cheapest
proof. An issue is a proposal, not a delivery commitment. Maintainer-accepted
issues define agreed work; release notes describe what actually shipped.

## Conventions

- **Code controls the loop.** Agents must not choose the next step or start agents.
- **Report observations accurately.** Unknown stays unknown; agent claims are labeled.
- **Prompts live in `prompts/`;** reply definitions live in `src/factory/messages.ts`.
- **Add an extension point with a working example that uses it.**
- Preserve existing permission controls and limits. Do not weaken checks to pass them.
- Update the relevant docs and demo when behavior changes. Do not fix the deliberate
  failures in `demo/first-version/`, `demo/wrong-fix-*/`, or `demo/self-heal/machina/`.
- Keep run artifacts and local planning notes out of commits. Sanitize reproductions
  before sharing; `runs/` can contain private prompts, code, paths, and raw output.

## Branches and commits

`main` is the only permanent branch. Branch from it for each change with a short
name such as `feat/compare-runs` or `fix/codex-login`. Keep each PR focused and
leave `main` usable. Working commits on a branch can be revised; PRs are
squash-merged into one coherent commit on `main`.

Use a [Conventional Commit](https://www.conventionalcommits.org) PR title:

```text
fix(cli): keep the contract when the brief is unchanged
```

Types are `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, and `ci`. Scope is
optional; add `!` for a breaking change. Use an imperative summary without a
final full stop. Do not add AI attribution lines such as `Co-Authored-By` or
"Generated with"; human co-authors may be credited.

Once published, preserve shared `main` history and release tags. Use follow-up
fixes or reverts rather than rewriting published changes.

## Pull requests and review

Explain the concrete problem, resulting behavior, and verification. Add regression
coverage for behavior changes and explain skipped checks. For prompt changes,
describe observed results if available; scripted tests cannot establish prompt
quality. Do not make paid calls just to open a PR. Clearly label any unverified
behavior or missing live evidence.

Human- and AI-assisted contributions have the same bar: the contributor must
understand the change, verify its claims, and respond to review. Maintainers may
request changes or decline work outside the agreed scope; the reason should be
recorded in the PR. Do not include private run folders or unrelated refactors.

## Releases

The project is an early preview distributed from source. The package is private
and there is no supported global executable. Follow the [release process](docs/releases.md)
for version metadata, verification, changelog entries, tags, and GitHub releases.
Before 1.0, breaking changes remain possible and must be explained in release notes.
