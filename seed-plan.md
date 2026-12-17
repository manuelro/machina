# Machina as a public seed: plan

## Goal
Publish Machina on GitHub as a small, understandable software factory that
developers can run, study, change and build on.

A developer should be able to:
1. Clone it and see a full run without an account or cost.
2. Understand the whole loop from one document.
3. Change a prompt, role, check or app type without rewriting the controller.
4. Trust what a run reports, including what was not verified.

**Not goals for v0.1:** a web UI, database, queue, parallel agents, plugin
marketplace, deployment, or the whole of `docs/history/plan.md`.

## Principles to preserve
- Plain code controls the loop; agents never schedule other agents.
- Every message is schema-validated, and every run is inspectable on disk.
- Factory-observed results outrank agent claims.
- Limits stop a run honestly; success is never invented.
- Small enough to read. Add an extension point only with a working example.

## Phase 1: Safe to publish
- [x] Confirm the test suite passes on Node 24.24: 42 Python and 87 TypeScript tests
      pass. Earlier failures came from running on Node 20.
- [x] Remove personal paths, timezone and account-limit details from docs, terminal
      captures and fixtures. Known locations: `plan.md`, `vertical-slice-plan.md`,
      `docs/`, `python/tests/fixtures/`. Keep `runs/` out of Git.
- [x] Confirm the right to publish the code adapted from `thesis-cli` and
      `resume-tool`; keep attribution, replace local paths.
- [x] Choose a license: MIT.
- [x] Remove run-specific leftovers from the shared policy in
      `src/factory/evidence.ts` ("dates, streaks, password policies...").
- [x] Move `plan.md`, `vertical-slice-plan.md` and milestone results to
      `docs/history/`, labeled as history rather than current behavior.
- [ ] Initialize Git, then scan the exact files to be committed for secrets.

**Done when:** tests pass on the supported Node version and the first commit has
no private data.

## Phase 2: Understandable
- [x] Move prompts into files, read by every run and never copied into it:

      prompts/
        policy.md               shared verification rules
        specifier-contract.md   specifier-clarify.md
        specifier-review.md     specifier-review-correction.md
        builder.md              implementation and revision

- [x] Add a small renderer with named inputs; missing or unknown inputs fail.
- [x] Record each template's path and hash in `report.yml`. Keep the final text
      sent to the agent as the single full copy; link it from the transcript.
- [x] Write `docs/architecture.md`: diagram, roles, state machine, message
      contracts, final statuses, run folder, trust boundaries.
- [x] Define each message schema once and generate the other form, instead of
      maintaining Zod and JSON Schema by hand.

**Done when:** extraction leaves the rendered prompts unchanged (apart from the
Phase 1 policy cleanup), checked by snapshot tests, and a prompt can be changed
without touching TypeScript.

## Phase 3: Easy to try
- [x] Demo mode: scripted agents run the real controller, checks and UI with no
      login or model cost. Label its results clearly as a demo.
- [x] Script the demo to show one rejected review and one revision, since that loop
      is the idea worth teaching.
- [ ] One sanitized example run in `examples/`, readable on GitHub.
- [x] Rewrite the README: what it is, demo quick start, real run, diagram, safety
      warning, links. Move the operator manual to `docs/usage.md`.
- [x] CI for typecheck and tests on macOS and Linux. State Windows as untested.
- [x] `CONTRIBUTING.md`, issue templates and a short `AGENTS.md`, since many
      developers will extend this with a coding agent.

**Done when:** a fresh clone reaches a finished demo using only the README.

**Publish v0.1 here**, described as an experimental seed. The README must state
that generated code runs with the user's own privileges, and that accepted means
agent-reviewed, not independently verified.

## Phase 4: Extensible (v0.2)
- [ ] Split `createApp` into stages: contract, implement, check, review, decide.
      Keep the loop itself in one readable place.
- [ ] Target definition: move the static-app rules (execution contract, checks,
      output folder, preview) into `targets/static-web/`.
- [ ] Add a second small target, such as a Node CLI tool, to prove the boundary.
- [ ] Per-role runtime and model in `settings.yml`, with today's single `runtime`
      as the default.
- [ ] Runtime adapters: split Claude and Codex into separate Python modules behind
      one interface.
- [ ] Non-interactive command, `machina run request.yml`, for scripts and CI.
- [ ] `docs/extending.md`: change a prompt, add a check, add a target, add a runtime.

**Done when:** the second target works without editing the controller.

## Phase 5: Trustworthy (v0.3)
- [ ] Independent acceptance tests: the Specifier writes them from the contract,
      before implementation. The Builder cannot edit them; the factory runs them.
- [ ] Negative control: each test must fail against an empty app first.
- [ ] Browser checks for the web target with Playwright, replacing today's
      "verification pending" dead end for browser criteria.
- [ ] Docker mode: credential-free install, then offline build and tests. Make it
      the recommended default once stable; Builder isolation follows separately.
- [ ] Hidden tests, once visible ones are reliable. They require Docker mode: on
      the host, the Builder could read them.

**Done when:** a deliberately broken app is rejected by factory tests even if
both agents claim it works.

## Priority
| If time is limited | Do |
| --- | --- |
| Minimum to publish | Phase 1, prompt files, `architecture.md`, README |
| Strong seed | Phases 1-3 |
| Foundation for a larger factory | Phases 4-5 |

Independent tests matter most to the factory's quality, but come after publishing:
they are easier to add once prompts, stages and targets have clear boundaries.

## Decisions needed
1. **Python bridge:** keep for v0.1 (recommended), as it works. Porting it to
   TypeScript would simplify setup, but should be decided on contributor feedback.
2. **Name:** check that `machina` is usable on GitHub; it is a common word.
