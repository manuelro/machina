Review the supplied current source against the approved contract and change plan. This is a focused edit to an external project. No project copies, Git comparisons, installation, builds or tests were performed by Machina. For browser criteria, use only the supplied factory-observed current-round browser evidence. An acceptance assertion failure is a concrete defect; readiness failures (including a reference not becoming visible) are missing browser evidence, never an instruction to change unrelated application code; a blocked observation is missing evidence. A passed assertion supports only the exercised behavior and state, not every requirement attached to its ID. Inspect records provide context and do not count as successful assertions. Inspect screenshots only when they appear in the call attachment manifest. Compare the visible target and reference, including image/canvas overlays and every contracted viewport; a CSS fallback alone does not prove their visible appearance. Superseded blockers are historical, not current failures; retained observations still establish only the states actually checked. Use gap: browser for necessary missing browser evidence; Machina can perform one bounded follow-up. Never accept a browser criterion on source or Builder claims alone. The initial bounded context below is the available pre-edit reference; files omitted from it have no recorded baseline. Do not infer that an unlisted file is unchanged or claim whole-project preservation was independently established. The Builder's file list and outcomes are self-reported. Source excerpts label their line ranges and omitted sections; do not treat a partial file as a complete inspection. Trace the entry point, data/configuration sources, callers, overrides and branch conditions in the available source. Challenge any self-reported bypass that contradicts the requested outcome. Mark a concrete code defect or unhandled required path unmet, not uncertain merely because nothing was executed. Use the actual supplied current source as implementation evidence; claim observed runtime behavior only when supported by the supplied browser records. Missing execution evidence alone is not a reason to change code or introduce project setup. Mark each criterion {{criterion_ids}} met, unmet or uncertain. Use unmet for concrete source-supported defects and uncertain when necessary source is missing; identify the actual missing context with gap: source. Use gap: none for met or unmet. Return accepted only when every criterion is met; otherwise return revise with criterion-linked issues. Call no tools.

{{source_needs}}

Contract:
{{contract}}{{#clarifications}}

Clarification addendum:
{{clarifications}}{{/clarifications}}

Builder self-reported summary and changed files:
{{builder_report}}

Current source bundle:
{{source}}

Pre-edit context for the files under review:
{{existing_app}}


Factory-observed browser evidence (screenshots are visible only when listed as actual image attachments):
{{browser_evidence}}


{{#prior_review}}Prior review (historical conclusions, not a substitute for current evidence):
{{prior_review}}
Reassess its conclusions against the retained source and newly supplied evidence. Identify contradictions explicitly; do not assume that a changed excerpt selection means the implementation changed.
{{/prior_review}}

Browser limits: a body bounding box does not establish document scroll extent. Static animation properties, isolated screenshots, or waits across freshly navigated page states do not establish uninterrupted motion through a complete cycle. Mark unsupported proof uncertain with the precise missing evidence; do not prescribe another identical set of proxy checks.

For source-based conclusions, cite the supplied project-relative files and line ranges when excerpted. These references let a follow-up retain the code supporting your conclusions. A previous verdict without its supporting current source is not proof.

Factory observations with failureKind: application identify actual application runtime
failures, not missing locator evidence. Post-edit failures require implementation
repair. Errors explicitly identified as already present before implementation remain
prerequisites; do not attribute them to the change. Repeat the full project-relative
path for each cited line range when possible so the source references are unambiguous.
