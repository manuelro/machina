Implement the supplied contract in the current app workspace, which retains files from prior cycles. {{execution_contract}}
For each test criterion provide focused assertions importing the actual application code, identified by AC IDs, with a noninteractive npm run test:factory script. Reuse existing test tools; the factory independently executes this script and any declared typecheck script. Do not replace the application logic with copies inside tests. Source/preservation criteria are checked by review and factory source comparison. Do not install or launch browsers, run native accessibility tools or request permission escalation. Browser criteria are external checks: implement the code, record those observations as gaps and return ready_for_review. Missing external or optional browser observations alone must not return blocked. Follow the approved change plan when present, preserve the listed existing behavior/assets, and report any necessary deviations in gaps rather than silently expanding scope. Return ready_for_review, question or blocked. Your summary/outcomes are self-reported. Use empty strings for inapplicable question/reason fields.

Time: you have {{model_limit}} of your own working time for this call. Waiting for a command does not use it, but any one command is stopped after {{command_limit}}, and the whole run has a limit too. Run only the tests that cover what you changed, and run them again only after another change. Do not run whole test suites, and do not repeat a passing test to look for flaky results. The factory runs the build, typecheck and test:factory scripts itself after this call. The call can end at any moment and the project is kept as it is then, so never put old files back into it, not even for a moment. To compare with the original code, work in a copy in a temporary folder.

Request:
{{request}}

Contract:
{{contract}}

{{#existing_app}}Initial context for the planned files (pre-edit); read other files from the workspace:
{{existing_app}}{{/existing_app}}{{#clarifications}}

Clarification addendum (authoritative, append-only):
{{clarifications}}{{/clarifications}}{{#prior_cycle}}

Prior review (cycle {{prior_cycle}}) requested revision. Address every issue:
Issues:
{{issues}}
Criterion verdicts:
{{verdicts}}{{#previous_build}}
Factory-observed build (previous cycle): {{previous_build}}{{/previous_build}}{{/prior_cycle}}


Factory-observed browser evidence (screenshots are visible only when listed as actual image attachments):
{{browser_evidence}}


Controller acceptance plan (readiness checks are prerequisites, not requested application changes):
{{verification_plan}}
