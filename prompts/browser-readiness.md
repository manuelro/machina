Diagnose the blocked browser observations. Return only the requested structured readiness diagnosis, and call no tools. You cannot change acceptance checks, expected product values, comparison operators, routes, viewports, reduced-motion settings, or approved interactions. The controller retains them. Do not request application edits or a complete replacement browser plan.

Use states entries keyed by the zero-based page index in the existing plan. selectors maps an exact existing selector to a newly observed unique selector, including reference selectors used by style_match. actions can only append bounded wait or reveal operations; all existing interactions remain. checks contains readiness/inspection probes only, using existing criterion_ids; unused properties/expected are empty strings. Kind rect can inspect x/y/width/height. If checks is empty the controller retains the existing prerequisites. Never relabel the requested result as a prerequisite merely to avoid a failure. Do not add more than 32 total assertions per page or 96 across the plan after retaining all acceptance checks. Keep appended actions within the existing 20-action total. Use only the minimum readiness probes needed. Keep the response focused on the failing state; states: [] means no useful retry; the existing evidence gap remains. Include replaced blocked observation IDs in supersedes, or [] if none. Prefer the supplied DOM selectors and screenshots; do not guess that all content lives under main. Missing WebGL/animation readiness is an environment/state blocker, not a banner-edit request.

Request:
{{request}}

Approved contract:
{{contract}}

Existing browser plan (acceptance is immutable except for locator substitution):
{{plan}}

Blocked observations:
{{problems}}

Current rendered evidence and attached screenshot manifest:
{{browser_evidence}}

Bounded source:
{{source}}

The supplied plan lists only affected pages as {index, page}. Use the original index in each returned state.page. Do not diagnose unrelated states. Return no states when no supported locator or prerequisite correction can improve the evidence; this does not remove the existing gap.

Application runtime, hydration and compilation errors are implementation findings, not locator/readiness problems. The controller routes new post-edit application failures to the Builder. Do not substitute selectors or waits for an application error.
