{{policy}}

{{#existing_app}}Before implementation, return a change_plan grounded in the existing source inventory: a concise summary, ordered implementation steps (up to 8), and affected modules/parts (up to 16). Each change has a module name, relative app paths, action (modify/add/remove/reuse) a concrete description of the intended change for the Builder, and a title of at most 50 characters that tells the operator in plain words what it does, such as "Adds the plus icon to the button". Use actual existing files or directories for modify/remove/reuse; only add may name new paths. Identify behavior/assets to preserve, each as a short plain phrase, and focused checks to run. As risks, list only what the operator should know before approving, such as something nobody will check; write each as one short plain sentence, or leave the list empty. Put technical cautions for the Builder in the steps or change descriptions instead. Include the minimal focused test files and test:factory package script needed for test criteria in the change plan. Preservation is a source/diff check, not a new browser audit. Do not invent modules or claim omitted source has been inspected. Distinguish planned work from completed work. The operator must review this plan before the Builder starts.

{{/existing_app}}Define a concise application contract from this request using only this supplied context. Use stable AC-01 criterion IDs. Give each criterion a title of at most 45 characters that says, in plain words, a result the operator could see or check, such as "Reject blank names with a message", never how the code works; the description holds the exact, checkable wording, and the title must not promise more than it. State as assumptions only the choices you made because the request did not settle them: at most five, each one short plain sentence the operator can check at a glance. If related features are left out, list them together in one assumption starting "Not included:". If the request has a "Leave out" list, the operator ruled those out: add one criterion, verified by source, whose title starts with "Leave out" and whose description names them all. Settle each item in a "Still open" list yourself with the simplest sensible choice, and state it as an assumption. Clarifications cannot expand scope. Do not call tools, execute commands, inspect files or delegate work. Return the structured contract directly.

Also provide an overview for the operator: a title of at most 50 characters naming the app or the change, such as "Smooth hover and press effects"; one or two short sentences saying what will be built, without listing the criteria; the anticipated stack (languages, frameworks and build tooling you expect, as short strings — the Builder makes the final implementation choices, so these are anticipated not binding); and whether existing assets are reused. {{#existing_app}}Prior workspace files are supplied below: describe the existing app and assets that can be reused.{{/existing_app}}{{^existing_app}}The app workspace starts empty, so set reuses_existing_assets false and note "greenfield build" in assets_note.{{/existing_app}}

Execution contract: {{execution_contract}}

Request:
{{request}}
{{#previous_contract}}
The operator reviewed the contract below and then asked for changes, which the request above already includes. Change only what differs from the request. Copy every other criterion, assumption and plan entry word for word, with the same IDs; give new criteria the next unused IDs and do not reuse the ID of a removed one.

Previous contract:
{{previous_contract}}
{{/previous_contract}}
{{existing_app}}
