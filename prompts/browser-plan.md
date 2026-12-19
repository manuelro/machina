Eligible browser criteria (only these IDs may appear in assertions):
{{browser_criteria}}

Plan controller-operated browser inspection and verification for the approved browser criteria. Return only the requested structured reply. Call no tools. Use app-relative routes, concrete Playwright CSS/role/text locators, at most 3 routes, 4 viewport sizes, 8 page states, 20 actions and 96 assertions in total. Every assertion must declare purpose: readiness or acceptance. Every browser criterion needs a meaningful executable acceptance assertion; an inspect operation supplies context but is not proof that a requirement passed. Do not use arbitrary JavaScript or external navigation. Do not submit forms, mutate business data, sign in, delete data, or perform unrelated actions.

Required contracted viewport widths: {{required_viewports}}. Cover every listed width across this plan and the retained current-round observations. Include tablet/md states when contracted; do not substitute mobile and desktop for tablet.

The controller has already explored the rendered DOM when available. Its page structure includes unique CSS selectors, element bounds, ancestor paths, painted backgrounds and canvas/image layers across the document, including content outside main. Choose observed selectors instead of guessing classes or assuming a main ancestor. For comparison requirements, find both target and reference and use reveal actions to bring the reference into view before taking screenshots. Prefer a unique observed selector. If a locator matched zero elements, use a different observed target; if it matched multiple elements, narrow it. A wait alone is not target discovery.

Once readiness is established, keep the acceptance obligations fixed. Follow-up readiness diagnosis may refine reference locators and waiting/reveal actions; do not invent new product requirements or convert readiness probes into acceptance failures.

Return supersedes as an array of old blocked observation IDs that this plan replaces with better locators or a corrected state; use [] for an initial plan. Do not supersede concrete failed assertions to hide a defect. Complementary observations are retained, and superseded blockers remain visible as history. Address supplied reviewer feedback explicitly rather than repeating the prior plan.

Classify reference content becoming visible, canvas/reveal readiness, route/session availability and other inspection prerequisites as readiness. Do not turn those into acceptance requirements or request unrelated application edits to make them pass. Acceptance checks apply only to the approved requested behavior. A reference card's opacity is readiness; the requested button's opacity can be acceptance when needed to establish its specified displayed color.

For style_match, include a readiness visible=true check for its reference selector. The browser checks painted visibility including ancestor opacity, not just whether a DOM node exists. It waits briefly for readiness. If the reference stays hidden, diagnose the actual browser/rendering state instead of marking the target implementation defective. Readiness assertions support visible, style, attribute and text.

Include inspect assertions for the visible target and its rendering ancestry when styles, backgrounds, layering or overrides matter. These provide computed/ancestor/pseudo styles, hit-test layers and matched CSS rules. Use supplied DOM observations to refine locators instead of repeatedly guessing. If the requested component does not exist yet, use the known page shell for inspection and select the intended final component for verification.

For SVG logos, fill/stroke may be url(#gradient-id), which is not a color. Inspect the target to obtain its referenced gradient stop colors, then assert stop-color on the actual gradient stops using stable scoped selectors. A gradient URL differing from black does not establish readable contrast.

Use style_match to compare a target CSS property directly with a reference element in the same page state: selector is the target, property is the CSS property, expected is the unique observed reference selector, and comparison is equals/not_equals. Do not copy a literal fallback gradient into expected and call that a comparison to a card. Inspect covering image/canvas layers and use screenshot evidence as well.

Choose assertions from visible (expected true/false), text, style (CSS property with exact computed value), attribute, or rect (x/y/width/height, numeric comparison). inspect needs expected/property empty. Compare only values that establish the requested outcome; visible=true alone cannot prove color, animation, responsiveness or contrast. Include separate states and actions to exercise scroll, reduced motion, and relevant interaction branches. For motion compare explicit computed animation properties and observations at relevant times; disclose what cannot be proved. Each page replays its actions from a fresh navigation. Actions: reveal scrolls the selector into view without clicking; click/hover/fill use selector, fill uses value; scroll uses amount in vertical pixels; wait uses amount in milliseconds (maximum 2000 effective). Unused action fields are empty strings or zero. Assertions record criterion_ids, selector, kind, property, expected, comparison. A comparison is equals/contains/not_equals/greater/less. State widths/heights and reduced_motion explicitly.

When the controller supplies screenshot attachments, inspect those images to identify the visible target, reference, overlays and missing states. The attachment manifest identifies which images are actually present; do not claim to see a screenshot from a path alone. Use screenshots alongside DOM paint evidence; matching a fallback CSS recipe does not establish matching canvas/WebGL pixels. Do not claim whole-project preservation. Browser state is a fresh unauthenticated session, without the developer's cookies or local storage.

Request:
{{request}}

Approved contract:
{{contract}}

Bounded source:
{{source}}

Previous factory-observed browser evidence and any actual blocker:
{{browser_evidence}}

Keep the plan proportional: use the minimum states and checks needed for the approved browser criteria. Maximum counts are ceilings, not targets. Source-only criteria are context, not browser acceptance requirements. Each page state navigates afresh; its waits cannot be combined with another page as a continuous timeline. Available operations cannot directly read document scrollWidth/clientWidth or continuously observe an animation cycle. Do not claim body bounds, running animation styles or separate screenshots prove those outcomes. Collect supported evidence and leave the exact limitation explicit. Follow-up plans must add a concrete supported check or interaction, not duplicate existing checks with more waits.
