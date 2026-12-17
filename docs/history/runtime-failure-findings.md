# Improvement run failures · 2026-12-16

The Claude call in `add-input-validators-NGRjqE` was rejected by the account's
five-hour usage limit. Its recorded reset was 4:30pm local time. The
runtime now recognizes both structured quota events and this message format,
including the reported reset time, without automatically retrying.

The Codex Builder in `add-proper-input-vaidator-with-their-cor-Iewl5A` finished
successfully at the CLI boundary and saved its source edits and final answer.
Machina rejected the new `tool_call` / `exec` event wrapper afterward. The parser
now accepts this wrapper for Builders only; other tool wrappers, delegation and
Specifier tool use remain rejected. Known protocol failures now carry a specific
diagnostic instead of a generic ValueError message.

Both saved Codex streams were replayed through the corrected parser and their
answers validated against the original schemas, without calling any model.
The preserved workspace then passed a fresh factory-observed install/build in
`runs/add-proper-input-vaidator-with-their-cor-Iewl5A/recovery-validation/`.
Its `check-1.yml` records the check and `check-1/dist/` contains the built app.
The original failed report and raw logs are preserved. Specifier review and
independent browser verification were not repeated or claimed.

Next.js `.next/` output and TypeScript `.tsbuildinfo` files are now excluded from
source snapshots, bundles and project inventories. Application directories such
as `app/`, `components/` and `lib/` are prioritized in the bounded context. The
recovery bundle includes the actual login source rather than generated caches.
