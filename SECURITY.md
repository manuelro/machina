# Security policy

## Reporting a vulnerability

Email [machina@abstract.voyage](mailto:machina@abstract.voyage) with the subject
`Machina security report`, or [report a vulnerability privately on GitHub](https://github.com/manuelro/machina/security/advisories/new).
Private vulnerability reporting is enabled for this repository. Do not use a public issue or PR for an undisclosed
vulnerability, credentials, private source, or exploit details.

Include the Machina version or commit, operating system, Node/Python versions,
coding runtime and CLI version, affected workflow, expected boundary, observed
impact, and minimal reproduction steps. Use a disposable sample project and
redact credentials and personal information. Do not send an entire run folder;
raw runtime artifacts can contain sensitive data.

The maintainer will assess the report, request only the evidence needed, and
coordinate any fix and disclosure with the reporter. There is no guaranteed
response time, bounty, or supported emergency response service. If you have not
received a reply, follow up in the same email thread. Public issues are suitable
for ordinary sanitized bugs once they contain no undisclosed security details.

## Supported versions

Machina is an early preview. Security work targets current `main` and the latest
tagged release when one exists. Older snapshots have no backport commitment.
Report a problem even if you cannot reproduce it on the latest revision, and
identify the revision you used.

## Execution and data boundaries

Machina runs local coding CLIs and application commands with your user privileges.
Generated builds are not container-isolated. External-project Builders edit the
selected project directly, and cancellation preserves edits already made. These
limitations are intentional and documented, not promises of adversarial containment.
Reports about violations of the stated controls or unexpected data exposure are welcome.

Keep `runs/`, replays, Mirror work, and introspection sessions private. Redaction of
selected logs does not sanitize raw CLI output. Never use real secrets in a
reproduction. See [local execution limitations](docs/usage.md#local-execution-limitations)
and [architecture trust boundaries](docs/architecture.md#trust-boundaries).
