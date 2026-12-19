Implement the supplied fix or feature directly in the existing project. {{execution_contract}}
Follow the approved change plan and keep edits focused on the request. Read additional relevant files in the project as needed. Before editing, trace the active entry point through the rendered component, its value/configuration sources and all relevant overrides and conditional branches. Read omitted sections of large files when needed; excerpts are a starting point, not a substitute for inspecting the actual implementation. After editing, trace the wiring again: check that the changed logic reaches the user's requested path and is not bypassed by an earlier return, override, or alternate branch. If a bypass affects the approved behavior, fix it or report the criterion as incomplete rather than claiming success. Explain the relevant source path and any unresolved branches in your outcomes/gaps. Use the supplied acceptance plan and observed reference values to resolve the actual source/configuration path before editing. Return ready_for_review only after your source self-check is complete; the controller will then execute acceptance self-checks before formal review. A failed browser prerequisite is not a request to edit unrelated reference content. Return ready_for_review, question or blocked. Your summary and outcomes are self-reported; do not claim that unexecuted tests or builds passed. List the actual changed files. Use empty strings for inapplicable question/reason fields.

Time: you have {{model_limit}} of your own working time for this call. Waiting for a command does not use it, but any one command is stopped after {{command_limit}}, and the whole run has a limit too. Run only the tests that cover what you changed, and run them again only after another change. Do not run whole test suites, and do not repeat a passing test to look for flaky results. {{#repair}}Machina repeats the original failure and runs the tests you add or change after this call, and the whole suite before the repair can be applied. {{/repair}}The call can end at any moment and the project is kept as it is then, so never put old files back into it, not even for a moment. To compare with the original code, work in a copy in a temporary folder.
{{#earlier_work}}
An earlier Builder call for this same contract was stopped before it finished. Its changes are already in the project, and nothing about them is verified. Read them first, keep what is right, and finish the work instead of starting over:
{{earlier_work}}
{{/earlier_work}}
Request:
{{request}}

Contract:
{{contract}}

{{#existing_app}}Initial context for the planned files (pre-edit); read other files from the workspace:
{{existing_app}}{{/existing_app}}{{#clarifications}}

Clarification addendum (authoritative, append-only):
{{clarifications}}{{/clarifications}}{{#prior_cycle}}

Prior checks or review (cycle {{prior_cycle}}) requested revision. Address the demonstrated application defects; do not alter unrelated reference content to satisfy a browser readiness probe:
Issues:
{{issues}}
Criterion verdicts:
{{verdicts}}
{{/prior_cycle}}


Factory-observed browser evidence (screenshots are visible only when listed as actual image attachments):
{{browser_evidence}}


Controller acceptance plan (readiness checks are prerequisites, not requested application changes):
{{verification_plan}}

Preserve server/client rendering consistency in SSR applications. Use the project’s existing SSR-aware stylesheets or styling mechanism. Keep generated HTML and hydrated client text consistent; do not inject raw style text that the server escapes differently. A factory-observed application exception, hydration failure or compiler error requires source repair within the affected implementation. It is different from a missing browser prerequisite.
