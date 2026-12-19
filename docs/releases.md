# Releases

Machina is an early preview distributed as source. `package.json` and
`package-lock.json` currently identify version `0.0.1`; this does not by itself
mean a release was published. `CHANGELOG.md` keeps pending work under **Unreleased**
until a maintainer actually tags and publishes a snapshot.

## Repository settings

The repository uses squash merges with the PR title/body, automatic deletion of
merged branches, and branch-update/auto-merge support. Issues hold actionable work;
Discussions hold questions and experience. The wiki is disabled so current docs
remain in the versioned source. The About description, documentation homepage,
and topics identify the project's actual scope.

The active [`main` ruleset](https://github.com/manuelro/machina/rules/30003145)
requires PRs, resolved review threads, linear history, and the GitHub Actions checks
`test (macos-latest)` and `test (ubuntu-latest)` against current base code. It blocks
branch deletion and force pushes for users without bypass. There is no mandatory
approval count while the project has one maintainer; contributors still receive
maintainer review. The repository owner has explicit bypass for initial snapshot
consolidation and recovery. Normal changes follow the PR process. Tighten bypass
and require an independent approval when there is another active maintainer.

The importable definition is [`.github/main-ruleset.json`](../.github/main-ruleset.json).
It includes this repository owner's public user ID and GitHub Actions integration
ID. It is a reference snapshot, not automatically applied by CI; forks must choose
their own actors/checks before importing it. GitHub settings are the effective policy.

The [release-tag ruleset](https://github.com/manuelro/machina/rules/30003208) blocks
deletion and force updates of `v*` tags, with no bypass actors. Its importable
definition is [`.github/release-tags-ruleset.json`](../.github/release-tags-ruleset.json).
It does not create a tag or release. A correction should receive a new version.

Private vulnerability reporting, dependency alerts, and automated dependency
security fixes are enabled. Secret scanning and push protection are enabled too.
Keep reporting routes aligned with [SECURITY.md](../SECURITY.md). These settings do
not replace command isolation, dependency review, or release verification.

## Prepare a release

1. Open a focused release PR. Update version metadata in both package files without
   changing dependencies, and move the relevant changelog entries into a dated
   section for the version that will be published.
2. Describe supported installation, CLI requirements, tested platforms, breaking
   changes, migration steps, and known limitations. Identify changes to settings,
   reports, source context, recovery, or extension interfaces explicitly. Do not
   imply that all historical run artifacts remain compatible without verifying it.
3. From a fresh checkout of the candidate, use `.nvmrc`, run `npm ci`, create the
   Python environment, and install `requirements.txt` as in [Contributing](../CONTRIBUTING.md).
4. Run `npm run typecheck` and `npm test`. For browser functionality, install
   Chromium and run `npm run test:browser`. Review actual macOS/Linux CI results;
   configured jobs alone are not a pass. Record which platforms/checks were exercised.
5. Run `npm run demo` and follow the documented first-run path. Exercise the
   [extension example](extensions.md), its failure case, and a sanitized saved-result
   fixture if formats changed. Keep output in temporary locations.
6. Check Markdown links/anchors, CLI command names, screenshots/captions, community
   contacts, and provenance notices. Do not include personal run artifacts or local plans.

Tests and the demo use scripted agents/fake CLIs and require no model calls.
Do not use a release checklist as authorization for paid smoke runs. Any explicitly
authorized live check must be labeled with its runtime/version and observed scope;
passing scripted tests does not establish provider/model quality.

## Publish the verified snapshot

After approval and merge, the maintainer tags the exact verified commit as
`v<version>` and publishes a GitHub release using the matching changelog section.
Mark preview releases appropriately. Publication and tag pushes are explicit
maintainer actions; preparing documentation does not perform them.

Until packaging changes are implemented, release installation means cloning the
repository, checking out the published tag, and following the source setup guide.
Do not advertise an npm global install, binary download, or supported `npx` command.
Keep setup instructions available in the tagged snapshot.

## Maintain compatibility and history

Before 1.0, breaking changes are possible, but release notes must explain their
impact and any required action. A growing user base needs predictable changes to
settings, saved evidence, recovery, and integrations even during preview.

Preserve published commits and tags. Correct a faulty release with a follow-up fix
or revert and a new version; never silently move an existing release tag. `main`
remains the development branch. Create a maintenance branch only when there is an
explicit support need and someone responsible for it. The [security policy](../SECURITY.md)
defines the limited support scope.
