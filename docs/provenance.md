# Code provenance

Machina includes code copied or adapted from earlier projects. The checked-in
records are [CLI provenance](cli-reuse-provenance.json) (`thesis-cli`) and
[runtime provenance](runtime-reuse-provenance.json) (`resume-tool`). Preserve their
recorded hashes when changing adapted code; they identify the recorded source
material, not the current contents of Machina files.

The `path` fields name files in those source projects. Some do not exist under
the same name in Machina. The current source comments identify these adaptations:

| Source material | Current Machina location |
| --- | --- |
| `thesis-cli` theme and interactive-terminal checks | `src/cli/ui/theme.ts`, `src/cli/interactive.ts` |
| `thesis-cli/src/core/preflight.ts` | `src/cli/readiness.ts` |
| `thesis-cli/src/cli/ui/chat_text.ts` | `src/cli/ui/terminal_text.ts` |
| `thesis-cli` document-library choices and chat/menu flow | `src/cli/ui/choices.tsx`, `src/cli/ui/app.tsx` |
| `resume-tool/ui/authoring_process.py` | `python/machina_runtime/process.py` |
| `resume-tool/ui/authoring_execution.py` | `python/machina_runtime/runtime.py` |
| `resume-tool/ui/provider_contract.py` and `ui/usage.py` | `python/machina_runtime/contracts.py`, `usage.py` |
| `resume-tool` process and runtime tests | `python/tests/test_process.py`, `test_runtime.py` |

Both inventories now include source URLs and revisions verified by matching every
recorded file hash against the original commit. The `thesis-cli` source contains an
MIT license, retained in [third-party notices](../THIRD_PARTY_NOTICES.md). The
`resume-tool` checkout's remote is `manuelro/resume`; its recorded revision has no
LICENSE or COPYING file, so `source_license` remains null. That omission does not
establish permission to redistribute it: maintainers need to settle the applicable
rights/notices before release. Do not guess a license or rewrite source hashes to
match current files. Machina's own declared license is [MIT](../LICENSE).

For new reused code, record its source URL/revision, original path, destination,
modifications, and applicable license/notice alongside the contribution. Keep
required notices intact and explain any uncertainty in the PR.
