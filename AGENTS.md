# Guide for coding agents

Machina is a small software factory: TypeScript runs a loop around two AI agents.
Read `docs/architecture.md` before changing the loop.

## Commands

- `npm run typecheck`
- `npm run test:bridge`: TypeScript tests, fast
- `npm test`: Python and TypeScript, several minutes; needs `.venv`
- Browser changes: `npm run setup:browser`, then `npm run test:browser` (opt-in)

See `CONTRIBUTING.md` for environment requirements and verification guidance.

Use the Node version in `.nvmrc`. On others the terminal tests fail misleadingly.

## Where things are

- `src/factory/controller.ts`: the loop
- `src/factory/messages.ts`, `prompts.ts`, `check.ts`: replies, templates, checks
- `src/cli/`: terminal interface (Ink)
- `src/demo/`, `demo/`: scripted demo and the app it builds
- `python/machina_runtime/`: one call to the Claude or Codex CLI
- `prompts/`: what the agents are told
- `src/factory/recovery.ts`, `repair.ts`: resumed work and Machina repairs
- `src/factory/self-*.ts`, `self.ts`: observation, evidence, storage and introspection
- `docs/extensions.md`: runnable scripted custom-check example

## Rules

- Follow `prompts/working-agreement.md` in your own work too. Every agent Machina runs gets it.
- Do not run `npm start` builds or call a model unless the user asks: it costs money
  and runs generated code on their machine. `npm run demo` is free.
- Do not edit or publish anything in `runs/`. It is private user data.
- `demo/first-version/` contains a deliberate bug. `demo/fix/` corrects it, and
  `demo/wrong-fix-*/` fail to on purpose. Do not fix the first version or the wrong fixes.
  `demo/self-heal/machina/` is a stand-in with a deliberate gap that `demo/self-heal/fix/` closes.
- Keep prompts in `prompts/` and message definitions in `messages.ts`.
- Never loosen CLI permission flags to make something work.
- Never present an agent's claim as an observed result.
- Commit or push only when the user asks. Follow "Branches and commits" in
  `CONTRIBUTING.md`, and never add AI attribution lines; never commit directly to `main` after the first commit.
