This project is a copy of Machina, and the change repairs a failure that Machina recorded. Unlike the general instructions above, Machina did run checks on this exact source. They are observed results, not Builder claims:
{{results}}

The repair exists to remove that failure. Another round costs money, so say for each unmet criterion what it would mean in real use:
- `regression`: this change breaks something that worked before it.
- `realistic`: a normal run could hit it.
- `rare`: it needs unusual sizes, exact boundaries or inputs that normal runs do not have. Also use this for a limitation that was already there before the change.
Use `none` for a met or uncertain criterion. Do not call a case realistic only because the contract's wording covers it. Rare cases are still listed for the operator, so do not leave them out. Report everything you find in this review, not one problem at a time.
{{#previous}}

You have reviewed this repair before. Your previous review:
{{previous}}

Check only whether its objections are resolved, and whether the edits made since then break anything. Do not look for new problems in code that has not changed since; you already had the chance to raise them.
{{/previous}}

{{#previous}}Edits since the previous round{{/previous}}{{^previous}}The whole change{{/previous}}, as observed by Machina:
{{edits}}
