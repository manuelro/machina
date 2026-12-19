# Changelog

Changes are summarized for users here. Version tags and GitHub releases identify
published snapshots; the version in `package.json` alone is not a release.

## Unreleased

Initial preview, currently versioned `0.0.1` in source. No stable compatibility
promise is made before 1.0. Installation is from a source checkout; the npm package
is private and no global executable is distributed.

### Included

- Contract approval, bounded implementation/review rounds, questions, and explicit
  stopping reasons using the selected Claude Code or Codex CLI.
- Static generated apps with factory-run installation, build, typecheck when declared,
  focused tests, source snapshots, and agent review.
- External-project edits in place, bounded source retrieval, and approved browser
  verification with local Chromium.
- Saved results, previews, recovery, offline external-run replay, diagnosis,
  optional paid postmortems, and operator confirmations.
- Machina repair workflows in Mirror with separate proof and explicit application.
- Advisory observation and explicitly paid, bounded introspection.
- Scripted demos/tests, contributor setup, reporting policies, architecture and
  extension documentation.

### Limitations

- Local commands run with user privileges; container isolation and hard CPU/memory
  caps are not implemented. Run artifacts can contain private data.
- External projects have no factory-run installation/build/tests or complete diff.
  Browser evidence covers exercised assertions only; authentication and non-GET
  network workflows are unsupported.
- Generated-app browser criteria remain pending. Generated-app tests are written
  by the Builder, not an independent acceptance authority.
- Codex reports no dollar cost; call/time limits cannot provide a dollar guarantee.
- POSIX process tooling is required. Windows is unsupported; real Chromium fixtures
  are opt-in and are not enabled in the default CI matrix.
- Internal extension interfaces and saved formats may change. Backward compatibility
  and migrations must be described when future releases change them.

See [scope and safety](README.md#scope-and-safety) and the [release process](docs/releases.md).
