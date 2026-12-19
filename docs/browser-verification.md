# Browser verification internals

Implementation reference for contributors. Start with the [architecture](architecture.md)
or [operator setup](usage.md#external-web-inspection-and-verification).

## Server and evidence lifecycle

`project-server.ts` associates listening processes with canonical project directories
using lsof and ps on macOS/Linux. Multiple plausible app servers are an explicit
blocker. Automatic startup supports direct Next.js/Vite dev scripts with installed
local dependencies and no predev/postdev hooks. URL output must match an owned
listening process before readiness is accepted. Owned process groups are cleaned
up at every exit; existing servers remain running.

`messages.ts` defines bounded browser plans: at most three routes, four viewports,
eight page states, 20 actions and 96 assertions. Contracted mobile/tablet/desktop
widths are checked before executing a plan. The controller first explores the rendered DOM. The tool-free Specifier then plans
from approved criteria, observed unique selectors, ancestor/paint maps and supplied
screenshots. It receives reviewer feedback when planning follow-up checks. `browser.ts` executes only maintained operations in isolated
Chromium contexts, captures DOM/ancestor/pseudo/computed/matched-style evidence,
and saves viewport screenshots. It blocks external navigation and non-GET
requests; authenticated sessions and state-mutating workflows are unsupported.
Browser binaries require one-time `npm run setup:browser` provisioning.

The controller supplies pre-edit observations to the Builder and post-edit
assertions to review. Each observation records criterion IDs, round, stage, app
identity, URL, viewport/media, expected/actual values and outcome. Each check is classified as readiness or acceptance. Reference visibility, reveal
state and rendering readiness are prerequisites; failure yields blocked browser
evidence and never an instruction to edit unrelated application code. Painted
visibility checks include ancestor opacity and viewport bounds and poll for up to
eight seconds within the run/check deadline. A live comparison requires a readiness
check for its reference. Old unclassified saved plans are replanned on recovery.

One initial discovery supplies existing references before implementation. The full
acceptance plan is generated from post-edit source and DOM after the Builder submits;
proposed components are never tested before construction. After acceptance execution,
one bounded diagnosis call returns a separate `BrowserReadinessDiagnosis` reply.
It can express only prerequisite probes, exact locator substitutions and appended
wait/reveal actions for indexed existing page states. The controller retains the
original acceptance assertions, expected values, comparison operators, interactive
actions and viewport/media matrix. Diagnosis cannot replace the full browser plan. Its affected pages alone are rerun,
with original indexes retained in captures and screenshot names; other current-round
results survive. Missing selectors share one attachment wait within a page assertion
batch, while counts and values are still read fresh.
Invalid diagnostic output retains source/evidence after one call, rather than
throwing an acceptance-signature error or retrying paid full-plan generation.
Readiness blockers gate their criterion IDs, leaving independent checks runnable.
Each blocked check, keyed by route, viewport, media and check identity, gets at
most one diagnosis per run. A resumed run inherits those keys when its parent
attempt saved a diagnosis, and the review's evidence follow-up skips criteria
whose blockers were already diagnosed. Blockers marked by `NO_WEBGL` are never
sent for diagnosis. Unresolved readiness does not stop implementation or source
review: affected browser criteria end `uncertain` with the actual blocker, so the
run ends verification-needed with no invented code defect. The Builder receives the
approved contract and available reference evidence before acceptance planning.

Chromium launches with `--enable-unsafe-swiftshader`. Current headless Chromium
otherwise has no WebGL, and WebGL canvases render blank. The session probes
WebGL once at launch. Off-origin navigation remains blocked.

After implementation, acceptance self-checks run before formal review. Demonstrated
acceptance failures return directly to implementation under the existing round
limits; they do not trigger an expensive review just to rediscover known failures.
`verification-N.yml` records these factory findings separately from agent reviews.
Formal review starts once self-checks pass. It can still identify defects that
require revision; one review is a target, not a guarantee.

External source-only and browser runs now have a no-progress stop. It compares
repeat findings and bounded hashes of inspected source (up to 64 files/8 MB, with
reported changed files prioritized). If a changed file cannot be inspected within
those bounds, the guard does not claim no progress. It never hashes or copies an
entire external project. Unchanged inspected source and findings stop before another
Builder call.
Valid reviews are saved before evidence-retrieval calls, so a failed follow-up
does not discard the completed review. Claude budget-exhaustion events are
reported as `limit_reached`, retaining observed checks and actual reported cost.
**Past runs** (`src/factory/past-runs.ts`) lists every saved run by what it needs now, and
offers resuming for saved implementations from interrupted, blocked, failed, limit-reached
and verification-pending attempts. A resume cancelled before any call is counted on its
parent instead of being listed.
`recovery.ts` validates the saved contract, request, submission and source path;
contract-only cancellations, unavailable source, demos and completed chains are
excluded. The latest usable attempt per recovery chain is shown.

`resumeApp` starts a separate run with `resumedFrom` provenance and fresh limits.
The operator reviews the reused contract and chooses **Resume verification**;
no contract-analysis call is made. Round one checks current source without a
Builder call. Browser observations and generated build/test checks are refreshed;
previous assertions are not reused as current proof. Only observed defects return
to the Builder in later rounds. Missing evidence alone retains the normal bounded
retrieval behavior. Prior clarifications and initial source context are retained,
and old Builder statements are labeled historical. External projects stay in place;
generated work is copied into the new attempt's workspace. Original run artifacts
are never updated. Each recovery attempt remains visible through normal result,
source, evidence and accounting views.

Missing collectable browser evidence gets one plan/inspection/review follow-up per
round, counting against existing call/time/cost limits. A duplicate follow-up plan
(including only more waits or reordered checks) skips another browser pass and review.
Planning replies restrict criterion IDs to approved browser criteria in their schema. Blocked or absent evidence
cannot be accepted. Source-only requests do not launch a browser.

Screenshot inputs cross the bridge as a bounded `images` array: at most six PNGs,
2 MB each, from the current attempt's browser directory. Claude receives native
image blocks through stream-json input; Codex receives initial --image attachments.
The normal tool/sandbox flags remain unchanged. Only actual attached images are
listed in the prompt manifest, and only current-round post-edit captures reach the
reviewer. Pre-edit captures inform planning and implementation. The installed CLI
must support image inputs; pixel interpretation still depends on the selected model.
No live model calls are needed to test transport.

A reveal operation scrolls an observed target into view. DOM maps include card and
paint containers outside main, canvas/image descendants, ancestor context and element
bounds. Locator failures record the actual match count. `style_match` compares a CSS
property across two observed elements in one state; screenshots and paint-layer
inspection remain necessary for canvas/overlay appearance.

Follow-ups merge observations by state/check identity rather than discarding earlier
viewports. An explicitly replaced blocker remains in history as `superseded`; it is
not counted as an active failure. A new tablet observation cannot retire a desktop
blocker. Concrete failures cannot be hidden by this mechanism. Capture IDs and
filenames include the attempt, so follow-ups do not overwrite earlier screenshots.
Text and image observations support only exercised states; they cannot prove pixel appearance,
whole-project regression coverage, source preservation or native assistive-technology
behavior. `browserEvidence` and `browserBlocker` are optional report fields, so old
saved reports retain their original meaning. `npm run test:browser` exercises a
real Chromium/local-server fixture without paid model calls.

## Evidence summaries and application health

Browser summaries prioritize compact current-round executable results and blockers
across viewport/media states before verbose inspection, within the existing 32k
character ceiling. Screenshot selection also balances viewport/media coverage.
Static animation styles and isolated screenshots do not prove uninterrupted motion;
body bounds do not prove document scroll extent. Unsupported proof remains uncertain.
Usage retains each call purpose and separates browser planning and diagnosis from
formal review in the time-and-cost view.

Application health is separate from browser readiness. Uncaught page exceptions,
hydration mismatch messages, visible development-error dialogs and HTTP 5xx responses
produce a typed application finding containing the observed error, a signature and
a screenshot when available. One finding per route replaces a cascade of unexecuted
selector assertions. Fresh post-edit application failures return directly to the
Builder before browser planning, readiness diagnosis or formal review. The existing
round, global and no-progress bounds still apply. An identical error observed on the
same route before implementation remains an explicit prerequisite; it is not
automatically attributed to the change. Browser setup, authentication and missing
reference content retain their readiness handling.
