# Machina

**Contract-driven software delivery with Claude Code or Codex.**

Machina puts an approved contract, bounded implementation loop, checks, and review
around the coding CLI you already use. One agent specifies and reviews; another
implements. TypeScript controls the next step, the limits, and when to stop.

Use it to build a static web app or make a focused change to an existing project.
Generated apps get factory-run builds and automated checks. External projects are
edited in place and receive source review, with Chromium verification for approved
browser criteria; Machina does not install, build, or test those projects itself.

**Early preview:** interfaces and saved formats may change before 1.0. Read the
[current scope](#scope-and-safety) before using it on a project you depend on.

## Try the free demo

Install Git and Node **>=24.24.0 <25**, including npm. Then:

```sh
git clone https://github.com/manuelro/machina.git
cd machina
# If you use nvm: nvm install && nvm use
npm ci
npm run demo
```

The demo needs no Python, AI account, or model calls. It copies checked-in sample
code and runs real installation, build, and test commands. Both agents initially
claim success; a failing test sends the work back for a correction:

```text
✔ Contract   5 criteria, approved by you
✖ Round 1    Tests failed → sent back to the Builder
             ✖ AC-03 rejects empty and blank names
✔ Round 2    Build and tests passed → accepted
```

![Recorded scripted demo with captions; final app contains sample habit data](docs/media/demo.gif)

The recording illustrates the workflow; run the demo for the current terminal UI.
[Video](docs/media/demo.mp4) · [How the recording is made](docs/media/README.md)

## Use your coding CLI

> Builder commands and generated builds run with your local user privileges.
> There is no container isolating them from your files, stored logins, or network.

From the cloned repository, install Python **>=3.10** and either
[Claude Code](https://code.claude.com/docs) or
[Codex CLI](https://developers.openai.com/codex/cli/), using their normal installation
and account login instructions. Then:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
# Set runtime: claude or runtime: codex in settings.yml before starting.
npm start
```

Machina checks the installed CLI's supported controls and account login. Readiness
checks make no model calls. Describing a task and submitting it starts a paid
contract call; you approve that contract before implementation begins. Codex does
not report dollar cost, so its dollar allowance cannot enforce a spending ceiling.
Time and call limits still apply.

Choose **New app** for a generated application, or **Open external project** and
enter an absolute directory to change an existing project. Tab opens a paid chat
to refine the request. For browser verification, first provision Chromium:

```sh
npm run setup:browser
```

External edits remain in place after cancellation. Generated applications retain
their workspace and checked snapshots. **Past runs** offers recovery of eligible
unfinished work. **Machina** opens free suggestions/history and an explicitly paid
introspection action with its own allowance.

See the [operator guide](docs/usage.md) for configuration, results, recovery,
previews, replay, and Machina repair.

## How it works

```text
request → contract → your approval → implementation → checks/evidence → review
                                         ↑                              │
                                         └──────── revision ────────────┘
```

Criteria identify what must change, what must be preserved, and the approved
verification method. Agent replies are validated before use. Failed factory
checks override positive agent claims. Missing evidence remains explicit.
Each run saves its prompts, replies, checks, spending, and stopping reason.

The test suite uses scripted agents and fake CLIs, so contributors need no model
account. [Contribution setup and checks](CONTRIBUTING.md)

## Scope and safety

| Workflow | What Machina establishes |
| --- | --- |
| Generated app or saved generated-app improvement | Static npm app with a lockfile and `dist/index.html`; factory-run build, declared typecheck/focused tests, and agent review. Generated-app browser criteria remain pending. |
| External project | Bounded source review in any language; current Chromium assertions for approved browser criteria. No factory-run installation, build, tests, whole-project snapshots, or complete diff. |
| Repair of Machina | Work in Mirror, free trial checks and review, then separate proof and explicit application. Nonblocking review findings can remain as notes; review completion alone does not mean a repair is proven or applied. |

- **Acceptance is bounded evidence.** Agent source review is an assessment. Browser
  results establish only exercised states and assertions. The Builder writes the
  generated-app tests; they are not an independent specification.
- **Local execution:** dependency lifecycle scripts are disabled for generated-app
  installation, but application build scripts still execute. Container isolation
  and hard CPU/memory limits are not implemented.
- **Platforms:** local verification has been performed on macOS. CI is configured
  for macOS and Linux; consult its actual run results for coverage. Windows is not
  supported by the POSIX process/server tooling.
- **External browser setup:** discovery requires `lsof` and `ps`; automatic startup
  supports direct Next.js/Vite dev commands with installed dependencies and no
  lifecycle hooks. Other projects can supply an already-running server. Fresh
  browser sessions do not support login or non-GET network workflows.
- **Privacy:** run artifacts can contain requests, source, local paths, and raw
  runtime output. Keep them private. [Execution limitations](docs/usage.md#local-execution-limitations)

## Documentation and participation

- [Operator guide](docs/usage.md): setup, configuration, workflows, and troubleshooting
- [Architecture](docs/architecture.md): subsystem map, control flow, contracts, and storage
- [Extension walkthrough](docs/extensions.md): a custom check with scripted agents
- [Contributing](CONTRIBUTING.md): first contributions, review, and maintenance decisions
- [Changelog](CHANGELOG.md) and [release process](docs/releases.md): preview status and release verification
- [Security reporting](SECURITY.md) and [community conduct](CODE_OF_CONDUCT.md)
- [Code provenance](docs/provenance.md)

Use [Issues](https://github.com/manuelro/machina/issues) for reproducible bugs and
actionable proposals, and [Discussions](https://github.com/manuelro/machina/discussions)
for questions and sharing experience. Discuss substantial new capabilities before
building them. Container isolation, independent acceptance tests, and broader application
targets are possible future work, without a promised delivery date.

## License

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
