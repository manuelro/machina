# Scoped verification: completed integration

The repeated validator runs exposed two shared workflow defects: preservation
requirements expanded into browser audits, and the reviewer requested observations
that the factory could not collect. Those evidence gaps were sent back as code
revisions, even when the source was identical.

The corrected contract records requested changes vs preservation and freezes each
criterion's evidence method. The factory executes focused tests and declared
typechecking in the checked snapshot, records bounded command output, and supplies
an observed source diff. Failed checks override positive agent claims. A typed
review-gap contract rejects unrequested browser/test requirements; one bounded
reviewer correction reuses the same implementation and checks. No extra Builder
cycle is spent on that correction. Test coverage gaps remain actionable code work.

## Real run

The original request was rerun through the installed Codex runtime, using the
latest saved app source:

> Implement proper input validators and their corresponding error states and
> feedback for the end user

Result: `agent_reviewed`, **one cycle, three model calls, all six criteria met**.

| Factory evidence | Result |
| --- | --- |
| Static build and `dist/index.html` | Passed |
| `npm run typecheck` | Passed |
| `npm run test:factory` | Four tests passed |
| Source comparison | Only the approved validation, form and test/script files changed |

The scoped tests import application code and cover blank/malformed/valid email
input, blank/nonblank passwords, untouched vs validated fields, simultaneous
errors, independent correction, and becoming invalid again after correction.
That last sequence exposed and fixed a real feedback defect in the existing form.

Evidence is in
`runs/implement-proper-input-validators-and-th-IAlZTv/`: `spec.yml`,
`check-1.yml`, `check-1-test-factory.log`, `source-diff-1.yml`, `review-1.yml`,
and `report.yml`. The build is `check-1/dist/`. Saved apps retains the single
**Login Popup** entry and now opens this accepted revision.
