Implement the supplied contract in the current app workspace, which retains files from prior cycles. {{execution_contract}}
For each test criterion provide focused assertions importing the actual application code, identified by AC IDs, with a noninteractive npm run test:factory script. Reuse existing test tools; the factory independently executes this script and any declared typecheck script. Do not replace the application logic with copies inside tests. Source/preservation criteria are checked by review and factory source comparison. Do not install or launch browsers, run native accessibility tools or request permission escalation. Browser criteria are external checks: implement the code, record those observations as gaps and return ready_for_review. Missing external or optional browser observations alone must not return blocked. Follow the approved change plan when present, preserve the listed existing behavior/assets, and report any necessary deviations in gaps rather than silently expanding scope. Return ready_for_review, question or blocked. Your summary/outcomes are self-reported. Use empty strings for inapplicable question/reason fields.

Request:
{{request}}

Contract:
{{contract}}

{{existing_app}}{{#clarifications}}

Clarification addendum (authoritative, append-only):
{{clarifications}}{{/clarifications}}{{#prior_cycle}}

Prior review (cycle {{prior_cycle}}) requested revision. Address every issue:
Issues:
{{issues}}
Criterion verdicts:
{{verdicts}}{{#previous_build}}
Factory-observed build (previous cycle): {{previous_build}}{{/previous_build}}{{/prior_cycle}}
